// 替所有現有資料重新推算衍生欄位（地點、地區、縣市），規則改了之後舊資料也會補上。
// 衍生欄位不算「修改」，不動 content_hash 和修改時間。用法：node src/backfill.js
import { loadSites } from './adapters/index.js';
import { config, log } from './config.js';
import { addDerivedFields, DERIVED_FIELDS } from './core/extract.js';
import { recomputeSiteFields } from './core/fields.js';
import { openDb, tx } from './core/store.js';

const db = openDb(config.dbFile);

// 一次性修正（只執行一次，記在 migrations 資料表）
db.exec('CREATE TABLE IF NOT EXISTS migrations (id TEXT PRIMARY KEY, ran_at TEXT NOT NULL)');
const MIGRATIONS = {
  // 104 通知信解析改版（欄位改名、去掉信件雜訊）造成的假「更新」：清掉修改紀錄，最新更新回到首次出現
  '2026-11-02-mail104-reparse': () => {
    db.prepare("DELETE FROM event_history WHERE event_id IN (SELECT id FROM events WHERE site_id = 'mail104')").run();
    db.prepare("UPDATE events SET updated_at = created_at, updated_run = created_run WHERE site_id = 'mail104'").run();
  },
  // 配對日報的公司、地點之前沒抓到，名稱少了「｜公司」：清掉 104 的資料，下次當作首次抓取，重讀最近 30 天的信
  '2026-11-03-mail104-company': () => {
    db.prepare("DELETE FROM event_history WHERE event_id IN (SELECT id FROM events WHERE site_id = 'mail104')").run();
    db.prepare("DELETE FROM events WHERE site_id = 'mail104'").run();
    db.prepare("DELETE FROM site_fields WHERE site_id = 'mail104'").run();
  },
  // 標題含「儲存」等字被當成按鈕，改拿「我要應徵」當標題：刪掉，下次讀信時用正確標題重新建立
  '2026-11-05-mail104-apply-button': () => {
    const bad = "SELECT id FROM events WHERE site_id = 'mail104' AND (name GLOB '我要應徵*' OR name GLOB '立即應徵*' OR name GLOB '應徵*')";
    db.prepare(`DELETE FROM event_history WHERE event_id IN (${bad})`).run();
    db.prepare(`DELETE FROM events WHERE id IN (${bad})`).run();
  },
  // 「類型：企業邀請／職缺通知」改成「發送者：企業／系統」。直接改存的欄位（不動修改時間），
  // 下次抓取時內容比對一致，不會被當成「修改」。workflow 在抓取前先跑一次 backfill，確保順序正確
  '2026-11-15-mail104-sender': () => {
    db.prepare(`UPDATE events SET fields_json = json_set(json_remove(fields_json, '$.類型'), '$.發送者',
        CASE json_extract(fields_json, '$.類型') WHEN '企業邀請' THEN '企業' ELSE '系統' END)
      WHERE site_id = 'mail104' AND json_extract(fields_json, '$.類型') IS NOT NULL`).run();
  },
  // 104 改成「同公司同名稱，每收到一封信就算一次更新」：清掉 104 的資料，下次當作首次抓取，從第一封信（最近 90 天）依序重算
  // ACCUPASS：之前把頁面側欄推薦、客服資訊的「標籤：值」也當成欄位。只留活動資料（JSON-LD）的欄位，
  // 修改紀錄裡這些雜項的變動也拿掉（只剩雜項的整筆刪掉），最新更新時間跟著重算
  '2026-12-02-accupass-clean-fields': () => {
    const KEEP = new Set(['日期', '結束日期', '地點', '地區', '縣市', '主辦單位']);
    const pick = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => KEEP.has(k)));
    const evs = db.prepare("SELECT id, fields_json FROM events WHERE site_id = 'accupass-com'").all();
    for (const e of evs) {
      db.prepare('UPDATE events SET fields_json = ? WHERE id = ?').run(JSON.stringify(pick(JSON.parse(e.fields_json))), e.id);
      for (const h of db.prepare('SELECT id, changes_json FROM event_history WHERE event_id = ?').all(e.id)) {
        const all = JSON.parse(h.changes_json);
        // 名稱、活動說明的修改照留
        const kept = Object.fromEntries(Object.entries(all).filter(([k]) => KEEP.has(k) || k === '名稱' || k === '活動說明'));
        if (!Object.keys(kept).length) db.prepare('DELETE FROM event_history WHERE id = ?').run(h.id);
        else db.prepare('UPDATE event_history SET changes_json = ? WHERE id = ?').run(JSON.stringify(kept), h.id);
      }
      const last = db.prepare('SELECT changed_at, run_id FROM event_history WHERE event_id = ? ORDER BY changed_at DESC, id DESC LIMIT 1').get(e.id);
      if (last) db.prepare('UPDATE events SET updated_at = ?, updated_run = ? WHERE id = ?').run(last.changed_at, last.run_id, e.id);
      else db.prepare('UPDATE events SET updated_at = created_at, updated_run = created_run WHERE id = ?').run(e.id);
    }
    db.prepare("DELETE FROM site_fields WHERE site_id = 'accupass-com'").run();
  },
  '2026-12-02-mail104-recount-daily': () => {
    // 同一天收到好幾封只算一次：再清一次，從第一封信重算（上一版是每封都算）
    db.prepare("DELETE FROM event_history WHERE event_id IN (SELECT id FROM events WHERE site_id = 'mail104')").run();
    db.prepare("DELETE FROM events WHERE site_id = 'mail104'").run();
    db.prepare("DELETE FROM site_fields WHERE site_id = 'mail104'").run();
  },
  '2026-12-02-mail104-recount': () => {
    db.prepare("DELETE FROM event_history WHERE event_id IN (SELECT id FROM events WHERE site_id = 'mail104')").run();
    db.prepare("DELETE FROM events WHERE site_id = 'mail104'").run();
    db.prepare("DELETE FROM site_fields WHERE site_id = 'mail104'").run();
  },
};
for (const [id, run] of Object.entries(MIGRATIONS)) {
  if (db.prepare('SELECT 1 FROM migrations WHERE id = ?').get(id)) continue;
  tx(db, () => {
    run();
    db.prepare("INSERT INTO migrations (id, ran_at) VALUES (?, datetime('now'))").run(id);
  });
  log(`[修正] 已執行 ${id}`);
}

const defaults = new Map(loadSites(config).map((s) => [s.adapter.id, s.adapter.defaultLocation]));
const rows = db.prepare('SELECT id, site_id, fields_json, description FROM events').all();
const update = db.prepare('UPDATE events SET fields_json = ? WHERE id = ?');
let changed = 0;
tx(db, () => {
  for (const r of rows) {
    const fields = JSON.parse(r.fields_json);
    for (const k of DERIVED_FIELDS) delete fields[k];
    addDerivedFields(fields, { defaultLocation: defaults.get(r.site_id), text: r.description });
    const json = JSON.stringify(fields);
    if (json !== r.fields_json) {
      update.run(json, r.id);
      changed++;
    }
  }
});
for (const siteId of new Set(rows.map((r) => r.site_id))) recomputeSiteFields(db, siteId);
db.close();
log(`[補齊] 衍生欄位：${rows.length} 筆中更新 ${changed} 筆`);
