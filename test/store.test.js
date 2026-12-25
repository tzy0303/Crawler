import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import beclass from '../src/adapters/beclass.js';
import { matchKey, upsertEvent } from '../src/core/differ.js';
import { getSiteFields, inferType, recomputeSiteFields } from '../src/core/fields.js';
import { openDb } from '../src/core/store.js';
import { runCrawl } from '../src/core/crawler.js';
import { mkdirSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const fixture = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('inferType', () => {
  assert.equal(inferType(['2026-01-01', '2026-02-03']), 'date');
  assert.equal(inferType([1, 2.5, 30]), 'number');
  assert.equal(inferType(['講座', '講座', '戶外', '講座']), 'enum');
  assert.equal(inferType([['講座', '付費'], ['戶外']]), 'tags');
});

test('用名稱判斷：新增 → 相同 → 只變動欄位不算修改 → 修改寫歷史', () => {
  const db = openDb(':memory:');
  const volatile = ['尚餘名額'];
  const ev = { name: '健行 A', url: 'u1', fields: { 地點: '台北', 尚餘名額: 5 }, description: 'd' };
  assert.equal(upsertEvent(db, 's', ev, { volatile }), 'new');
  assert.equal(upsertEvent(db, 's', ev, { volatile }), 'same');
  assert.equal(upsertEvent(db, 's', { ...ev, name: '健行　A', fields: { 地點: '台北', 尚餘名額: 1 } }, { volatile }), 'same');
  assert.equal(upsertEvent(db, 's', { ...ev, fields: { 地點: '新竹', 尚餘名額: 1 } }, { volatile }), 'updated');
  const row = db.prepare('SELECT * FROM events').get();
  assert.equal(db.prepare('SELECT COUNT(*) n FROM events').get().n, 1);
  assert.ok(row.updated_at >= row.created_at);
  const hist = db.prepare('SELECT changes_json FROM event_history').all();
  assert.equal(hist.length, 1);
  assert.deepEqual(JSON.parse(hist[0].changes_json), { 地點: { from: '台北', to: '新竹' } });
});

test('動態欄位：只有出現率夠高的欄位可篩選', () => {
  const db = openDb(':memory:');
  for (let i = 0; i < 10; i++) {
    const fields = { 類別: i % 2 ? '講座' : '戶外', 活動日期: `2026-11-${10 + i}` };
    if (i === 0) fields['雜項'] = 'x';
    upsertEvent(db, 's', { name: `e${i}`, fields });
  }
  recomputeSiteFields(db, 's');
  const f = Object.fromEntries(getSiteFields(db, 's').map((x) => [x.key, x]));
  assert.equal(f['類別'].type, 'enum');
  assert.equal(f['活動日期'].type, 'date');
  assert.ok(!('雜項' in f));
});

test('runCrawl 用 fixture 跑兩次：第二次 0 新增 0 修改', async () => {
  const db = openDb(':memory:');
  const list = fixture('beclass-list.html');
  const detail = fixture('beclass-detail.html');
  const fetch = async (url) => (url.includes('ShowList') ? (url.endsWith('page=1') ? list : '<html></html>') : detail);
  const opts = { fetch, log: () => {}, maxPages: 3, initialPages: 3 };
  const r1 = await runCrawl(db, beclass, opts);
  assert.equal(r1.newCount, 20);
  const r2 = await runCrawl(db, beclass, opts);
  assert.equal(r2.newCount, 0);
  assert.equal(r2.updatedCount, 0);
  assert.ok(getSiteFields(db, 'beclass', { all: true }).some((f) => f.key === '縣市'));
});

test('合併另一個資料庫的網站資料：整批取代該網站，id 重新編號不衝突', async () => {
  const { mergeSitesFrom } = await import('../src/core/merge.js');
  const dir = new URL('./fixtures/_merge/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const srcFile = fileURLToPath(new URL('src.db', dir));
  try {
    const src = openDb(srcFile);
    let batch = [{ name: 'A 活動', url: 'a', fields: { 地點: '台北' } }, { name: 'B 活動', url: 'b', fields: { 地點: '台中' } }];
    const ad = { id: 'beclass', name: 'BeClass', baseUrl: 'x', collect: async () => batch };
    await runCrawl(src, ad, { log: () => {} });
    batch = [{ ...batch[0], fields: { 地點: '高雄' } }, batch[1]];
    await runCrawl(src, ad, { log: () => {} });
    src.exec('PRAGMA journal_mode = DELETE;');
    src.close();

    const db = openDb(':memory:');
    for (const n of ['h1', 'h2', 'h3']) upsertEvent(db, 'huashan', { name: n, fields: {} });
    upsertEvent(db, 'beclass', { name: '舊的', fields: {} });
    mergeSitesFrom(db, srcFile, () => {});

    assert.deepEqual(db.prepare("SELECT name FROM events WHERE site_id = 'beclass' ORDER BY name").all().map((r) => r.name), ['A 活動', 'B 活動']);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM events WHERE site_id = 'huashan'").get().n, 3);
    const a = db.prepare("SELECT * FROM events WHERE name = 'A 活動'").get();
    assert.equal(JSON.parse(a.fields_json)['地點'], '高雄');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM event_history WHERE event_id = ?').get(a.id).n, 1);
    assert.equal(db.prepare('SELECT site_id FROM crawl_runs WHERE id = ?').get(a.updated_run).site_id, 'beclass');
  } finally {
    for (const f of ['src.db', 'src.db-wal', 'src.db-shm']) { try { unlinkSync(new URL(f, dir)); } catch {} }
  }
});

test('合併：家裡的資料庫是空的或少了一半以上時不合併，主資料庫完全不動', async () => {
  const { mergeSitesFrom } = await import('../src/core/merge.js');
  const dir = new URL('./fixtures/_merge/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const srcFile = fileURLToPath(new URL('shrunk.db', dir));
  const makeSrc = (n) => {
    for (const f of ['shrunk.db', 'shrunk.db-wal', 'shrunk.db-shm']) { try { unlinkSync(new URL(f, dir)); } catch {} }
    const src = openDb(srcFile);
    // 剛重建的資料庫：只有一次抓取紀錄，活動 n 筆
    src.prepare("INSERT INTO crawl_runs (site_id, trigger, started_at, status) VALUES ('beclass', 'schedule', '2026-12-25 06:00:00', 'success')").run();
    for (let i = 0; i < n; i++) upsertEvent(src, 'beclass', { name: `新${i}`, fields: {} });
    src.exec('PRAGMA journal_mode = DELETE;');
    src.close();
  };
  try {
    const db = openDb(':memory:');
    for (let i = 0; i < 50; i++) upsertEvent(db, 'beclass', { name: `線上${i}`, fields: {} });
    for (let i = 0; i < 20; i++) upsertEvent(db, 'huashan', { name: `h${i}`, fields: {} });
    const snapshot = () => db.prepare('SELECT site_id, name FROM events ORDER BY id').all();
    const before = snapshot();
    const runsBefore = db.prepare('SELECT COUNT(*) n FROM crawl_runs').get().n;

    for (const n of [0, 24]) {
      makeSrc(n);
      assert.throws(() => mergeSitesFrom(db, srcFile, () => {}), /不合併/, `片段 ${n} 筆不能取代線上 50 筆`);
      assert.deepEqual(snapshot(), before);
      assert.equal(db.prepare('SELECT COUNT(*) n FROM crawl_runs').get().n, runsBefore);
    }

    makeSrc(25); // 剛好一半：正常合併
    mergeSitesFrom(db, srcFile, () => {});
    assert.equal(db.prepare("SELECT COUNT(*) n FROM events WHERE site_id = 'beclass'").get().n, 25);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM events WHERE site_id = 'huashan'").get().n, 20);
  } finally {
    for (const f of ['shrunk.db', 'shrunk.db-wal', 'shrunk.db-shm']) { try { unlinkSync(new URL(f, dir)); } catch {} }
  }
});

test('地點統一：活動地點/地區/預設地點 → 地點；補上的地點不算修改', async () => {
  const { addDerivedFields } = await import('../src/core/extract.js');
  const a = { 活動地點: '華山 東2館' };
  assert.deepEqual(addDerivedFields(a), ['地點']);
  assert.equal(a['地點'], '華山 東2館');
  const b = { 工作地點: '台北市大安區' };
  addDerivedFields(b);
  assert.equal(b['地點'], '台北市大安區');
  assert.equal(b['地區'], '臺北市大安區');
  assert.equal(b['縣市'], '臺北市');
  const c = { 日期: '2026-11-01' };
  addDerivedFields(c, { defaultLocation: '華山1914（臺北市中正區）' });
  assert.equal(c['地點'], '華山1914（臺北市中正區）');
  assert.equal(c['縣市'], '臺北市');

  // 舊資料沒有地點欄位，之後補上「地點」不應被判成修改
  const db = openDb(':memory:');
  upsertEvent(db, 'h', { name: '展覽', fields: { 活動地點: '東2館' } });
  let batch = [{ name: '展覽', fields: { 活動地點: '東2館' } }];
  const ad = { id: 'h', name: 'h', baseUrl: 'x', collect: async () => batch };
  const r = await runCrawl(db, ad, { log: () => {} });
  assert.equal(r.updatedCount, 0);
  assert.equal(JSON.parse(db.prepare('SELECT fields_json FROM events').get().fields_json)['地點'], '東2館');
});

test('地區：只取縣市＋鄉鎮市區兩層', async () => {
  const { deriveArea, addDerivedFields } = await import('../src/core/extract.js');
  assert.equal(deriveArea('845台灣高雄市內門區內豊里內埔82號'), '高雄市內門區');
  assert.equal(deriveArea('桃園市桃園區中正路100號'), '桃園市桃園區');
  assert.equal(deriveArea('台東縣台東市中華路一段'), '臺東縣臺東市');
  assert.equal(deriveArea('桃園市平鎮區中豐路'), '桃園市平鎮區');
  assert.equal(deriveArea('高雄市前鎮區成功二路'), '高雄市前鎮區');
  assert.equal(deriveArea('5F FORUM（台灣台北市中山區南京西路14號）'), '臺北市中山區');
  assert.equal(deriveArea('臺北市大安森林公園'), '臺北市');
  assert.equal(deriveArea('Google Meet 線上'), '線上');
  // 沒有地點欄位時，從活動說明找地址
  const f = { 日期: '2026-11-01' };
  addDerivedFields(f, { text: '時間：下午兩點\n地點：宜蘭縣羅東鎮中正北路' });
  assert.equal(f['地區'], '宜蘭縣羅東鎮');
  assert.equal(f['縣市'], '宜蘭縣');
});

test('只是多了欄位（∅ → 有值）不算更新', () => {
  const db = openDb(':memory:');
  upsertEvent(db, 's', { name: 'A', fields: { 地點: '台北' } });
  assert.equal(upsertEvent(db, 's', { name: 'A', fields: { 地點: '台北', 類型: '企業邀請' } }), 'same');
  assert.equal(JSON.parse(db.prepare('SELECT fields_json FROM events').get().fields_json)['類型'], '企業邀請');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM event_history').get().n, 0);
  assert.equal(upsertEvent(db, 's', { name: 'A', fields: { 地點: '高雄', 類型: '企業邀請' } }), 'updated');
});

test('同一筆用網站 ID 判斷：改名算修改、同名不同 ID 分開、舊資料用名稱認領', () => {
  const db = openDb(':memory:');
  assert.equal(upsertEvent(db, 's', { name: '2/14 司馬庫斯', url: 'u', sourceId: 'r1', fields: { 地點: '新竹' } }), 'new');
  assert.equal(upsertEvent(db, 's', { name: '2/13 司馬庫斯', url: 'u', sourceId: 'r1', fields: { 地點: '新竹' } }), 'updated');
  const rows = db.prepare("SELECT id, name FROM events WHERE site_id = 's'").all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, '2/13 司馬庫斯');
  const h = JSON.parse(db.prepare('SELECT changes_json FROM event_history WHERE event_id = ?').get(rows[0].id).changes_json);
  assert.deepEqual(h['名稱'], { from: '2/14 司馬庫斯', to: '2/13 司馬庫斯' });
  // 同一次抓取裡同標題、不同 ID：算同一筆，只記第一個看到的，後面的不蓋掉
  const seen = new Set();
  assert.equal(upsertEvent(db, 's', { name: '親子營', url: 'a', sourceId: 'x1', fields: { 活動日期: '2026-11-02' } }, { seen }), 'new');
  assert.equal(upsertEvent(db, 's', { name: '親子營', url: 'b', sourceId: 'x2', fields: { 活動日期: '2026-11-09' } }, { seen }), 'same');
  assert.equal(db.prepare("SELECT source_id FROM events WHERE name = '親子營'").get().source_id, 'x1');
  // 舊資料沒有 ID：用名稱認領並補上 ID，不算新增
  upsertEvent(db, 's', { name: '舊活動', url: 'c', sourceId: null, fields: {} });
  assert.equal(upsertEvent(db, 's', { name: '舊活動', url: 'c', sourceId: 'old1', fields: {} }), 'same');
  assert.equal(db.prepare("SELECT source_id FROM events WHERE name = '舊活動'").get().source_id, 'old1');
});

test('比對鍵：公司（作者）＋標題', () => {
  assert.equal(matchKey('工程師｜A 公司', { 公司: 'A 公司' }), JSON.stringify(['A 公司', '工程師'])); // 104
  assert.equal(matchKey('電影收藏（ppp）', { 作者: 'ppp' }), JSON.stringify(['ppp', '電影收藏'])); // IT 邦幫忙
  assert.equal(matchKey('團扇工作坊', {}, 'OWN1'), JSON.stringify(['OWN1', '團扇工作坊'])); // BeClass
  assert.equal(matchKey('華山市集', {}), JSON.stringify(['', '華山市集'])); // 自訂網站
  assert.notEqual(matchKey('11/14 團扇工作坊', {}, 'O'), matchKey('11/21 團扇工作坊', {}, 'O')); // 標題照原樣比
});

test('網站重開換 ID：公司（作者）＋標題相同就接回原本那筆（所有網站）', () => {
  const db = openDb(':memory:');
  const job = (id, extra = {}) => ({ name: '工程師｜A 公司', url: `https://www.104.com.tw/job/${id}`, sourceId: id,
    fields: { 公司: 'A 公司', 薪資: '月薪 4萬', ...extra } });
  assert.equal(upsertEvent(db, 's', job('j1')), 'new');
  // 下一次抓取（新的 seen）
  assert.equal(upsertEvent(db, 's', job('j2'), { seen: new Set() }), 'same');
  let rows = db.prepare('SELECT source_id, url FROM events').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_id, 'j2');
  assert.equal(rows[0].url, 'https://www.104.com.tw/job/j2');
  // 重開又改了薪資：算修改
  assert.equal(upsertEvent(db, 's', job('j3', { 薪資: '月薪 5萬' }), { seen: new Set() }), 'updated');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM events').get().n, 1);
  // 不同公司同職稱：分開
  assert.equal(upsertEvent(db, 's', { ...job('k1'), name: '工程師｜B 公司', fields: { 公司: 'B 公司' } }), 'new');
  // 104 信裡沒寫公司的舊資料：之後有公司的同職稱認領它
  assert.equal(upsertEvent(db, 'm', { name: '設計師', url: 'x', sourceId: 'd1', fields: {} }), 'new');
  assert.equal(upsertEvent(db, 'm', { name: '設計師｜C 公司', url: 'y', sourceId: 'd2', fields: { 公司: 'C 公司' } }, { seen: new Set() }), 'updated');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM events WHERE site_id = 'm'").get().n, 1);

  // BeClass：重開換 rid、改了日期，同承辦人員同標題 → 同一筆，改日期算修改
  const bc = (rid, date, owner = 'OWN1') => ({ name: '團扇工作坊', url: `https://www.beclass.com/rid=${rid}`, sourceId: rid, owner,
    fields: { 活動日期: date } });
  assert.equal(upsertEvent(db, 'b', bc('r1', '2026-11-14')), 'new');
  assert.equal(upsertEvent(db, 'b', bc('r2', '2026-11-21'), { seen: new Set() }), 'updated');
  assert.equal(db.prepare("SELECT source_id FROM events WHERE site_id = 'b'").get().source_id, 'r2');
  // 別的承辦人員辦的同名活動：分開
  assert.equal(upsertEvent(db, 'b', bc('r9', '2026-11-21', 'OWN2'), { seen: new Set() }), 'new');
  // RSS（partial，沒有承辦人員）：只比標題，認得已有的，不新增
  assert.equal(upsertEvent(db, 'b', bc('r3', '2026-11-28', null), { partial: true, seen: new Set() }), 'same');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM events WHERE site_id = 'b'").get().n, 2);
  assert.match(db.prepare("SELECT match_key FROM events WHERE source_id = 'r3'").get().match_key, /OWN/);
});

test('舊資料庫加比對鍵：同公司同標題、不同 ID 的合併成一筆，不同標題的不動', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { rmSync } = await import('node:fs');
  const file = join(tmpdir(), `matchkey-${process.pid}.db`);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, site_id TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
    url TEXT, source_id TEXT, fields_json TEXT NOT NULL DEFAULT '{}', description TEXT, content_hash TEXT, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, created_run INTEGER, updated_run INTEGER);
    CREATE TABLE event_history (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL REFERENCES events (id),
    run_id INTEGER, changed_at TEXT NOT NULL, changes_json TEXT NOT NULL);
    INSERT INTO events VALUES (1,'b','營隊','營隊','u1','r1','{"活動日期":"2026-11-01"}',NULL,'h','2026-10-01 06:00:00','2026-10-01 06:00:00','2026-10-05 06:00:00',1,1);
    INSERT INTO events VALUES (2,'b','營隊','營隊','u2','r2','{"活動日期":"2026-11-08"}',NULL,'h','2026-10-06 06:00:00','2026-10-06 06:00:00','2026-10-09 06:00:00',2,2);
    INSERT INTO events VALUES (3,'b','講座','講座','u3','r3','{"活動日期":"2027-02-01"}',NULL,'h','2026-10-01 06:00:00','2026-10-01 06:00:00','2026-10-09 06:00:00',1,1);
    INSERT INTO events VALUES (4,'b','說明會','說明會','u4','r4','{"活動日期":"2027-02-01"}',NULL,'h','2026-10-03 06:00:00','2026-10-03 06:00:00','2026-10-09 06:00:00',1,1);`);
  old.close();
  try {
    const db = openDb(file);
    const rows = db.prepare('SELECT id, name, source_id, url, created_at, last_seen_at, match_key FROM events ORDER BY id').all();
    assert.deepEqual(rows.map((r) => r.id), [1, 3, 4]);
    assert.equal(rows[0].name, '營隊');
    assert.equal(rows[0].source_id, 'r2');
    assert.equal(rows[0].url, 'u2');
    assert.equal(rows[0].created_at, '2026-10-01 06:00:00');
    assert.equal(rows[0].last_seen_at, '2026-10-09 06:00:00');
    assert.ok(rows.every((r) => r.match_key));
    db.close();
  } finally {
    rmSync(file, { force: true });
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
  }
});

test('舊版資料庫升級：拿掉名稱唯一限制、同 ID 重複的合併成一筆並記下改名', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { rmSync } = await import('node:fs');
  const file = join(tmpdir(), `migrate-${process.pid}.db`);
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, site_id TEXT NOT NULL, name TEXT NOT NULL, name_key TEXT NOT NULL,
    url TEXT, source_id TEXT, fields_json TEXT NOT NULL DEFAULT '{}', description TEXT, content_hash TEXT, created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, created_run INTEGER, updated_run INTEGER, UNIQUE (site_id, name_key));
    CREATE TABLE event_history (id INTEGER PRIMARY KEY AUTOINCREMENT, event_id INTEGER NOT NULL REFERENCES events (id),
    run_id INTEGER, changed_at TEXT NOT NULL, changes_json TEXT NOT NULL);
    INSERT INTO events VALUES (1,'b','舊名','舊名','u','r9','{}',NULL,'h1','2026-11-01 10:00:00','2026-11-01 10:00:00','2026-11-02 12:00:00',1,1);
    INSERT INTO events VALUES (2,'b','新名','新名','u','r9','{"地點":"台北"}',NULL,'h2','2026-11-03 12:00:00','2026-11-03 12:00:00','2026-11-03 12:00:00',5,5);
    INSERT INTO event_history VALUES (1,1,2,'2026-11-01 20:00:00','{"地點":{"from":null,"to":"x"}}');`);
  old.close();
  try {
    const db = openDb(file);
    assert.doesNotMatch(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'events'").get().sql, /UNIQUE/);
    const rows = db.prepare('SELECT * FROM events').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, 1); // 保留最早的那筆
    assert.equal(rows[0].created_at, '2026-11-01 10:00:00');
    assert.equal(rows[0].name, '新名');
    assert.equal(rows[0].updated_at, '2026-11-03 12:00:00');
    const hist = db.prepare('SELECT changes_json FROM event_history WHERE event_id = 1 ORDER BY changed_at').all().map((r) => JSON.parse(r.changes_json));
    assert.equal(hist.length, 2);
    assert.deepEqual(hist[1]['名稱'], { from: '舊名', to: '新名' });
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    db.close();
  } finally {
    rmSync(file, { force: true });
    rmSync(`${file}-wal`, { force: true });
    rmSync(`${file}-shm`, { force: true });
  }
});

test('資料品質：最近資料某欄位填寫率大幅下降、或抓到 0 筆時回報', async () => {
  const { checkQuality } = await import('../src/quality.js');
  const db = openDb(':memory:');
  const now = Date.parse('2026-11-04T12:00:00+08:00');
  const add = (i, fields, seen) => db.prepare(
    `INSERT INTO events (site_id, name, name_key, fields_json, created_at, updated_at, last_seen_at) VALUES ('s', ?, ?, ?, ?, ?, ?)`,
  ).run(`活動${i}`, `活動${i}`, JSON.stringify(fields), seen, seen, seen);
  for (let i = 0; i < 20; i++) add(i, { 公司: '甲公司', 薪資: '面議' }, '2026-10-01 12:00:00'); // 以前：都有公司
  for (let i = 20; i < 35; i++) add(i, { 薪資: '面議' }, '2026-11-04 11:00:00'); // 最近：公司不見了
  const problems = checkQuality(db, { now });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /「公司」填寫率從 100% 掉到 0%/);

  db.prepare("INSERT INTO crawl_runs (site_id, trigger, started_at, status, seen) VALUES ('s', 'cli', '2026-11-04 11:00:00', 'done', 0)").run();
  assert.ok(checkQuality(db, { now }).some((p) => /抓到 0 筆/.test(p)));
});

test('用標題找同一筆時有用到索引（不會每新增一筆就掃過整個網站）', () => {
  const db = openDb(':memory:');
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM events
    WHERE site_id = ? AND json_extract(match_key, '$[1]') = ?`).all('s', 't').map((r) => r.detail).join('\n');
  assert.match(plan, /idx_events_match_title/);
});
