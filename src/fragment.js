// 網站資料片段：家裡電腦抓的 BeClass 匯出成片段，雲端再併進主資料庫。
// 有 SITE_PASSWORD 時片段會加密（public repo 也看不到內容）。
// 先壓縮再加密（加密後就壓不小了）：GitHub API 不收太大的檔案。合併時沒壓縮的舊片段也能讀。
// 用法：node src/fragment.js export <網站id> <輸出檔>
//       node src/fragment.js merge <片段檔>
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';
import { config, log } from './config.js';
import { mergeSitesFrom } from './core/merge.js';
import { openDb } from './core/store.js';
import { assertStrongPassword, decryptBytes, encryptBytes, isEncrypted } from './shared/crypto.js';

const [cmd, a, b] = process.argv.slice(2);
const password = process.env.SITE_PASSWORD?.trim();
// 暫存檔是「未加密」的資料庫：不管成功或失敗都要刪掉（含 SQLite 的 -wal、-shm）
const tmp = join(tmpdir(), `fragment-${process.pid}.db`);
const isGzip = (b) => b[0] === 0x1f && b[1] === 0x8b;
const removeTmp = () => {
  for (const f of [tmp, `${tmp}-wal`, `${tmp}-shm`]) if (existsSync(f)) unlinkSync(f);
};

/** 複製一份資料庫，只留 siteId 這個網站，回傳未加密的檔案內容與筆數 */
function extractSite(siteId) {
  const db = openDb(config.dbFile);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
  const copy = new DatabaseSync(tmp);
  try {
    copy.prepare('DELETE FROM event_history WHERE event_id IN (SELECT id FROM events WHERE site_id <> ?)').run(siteId);
    for (const t of ['events', 'site_fields', 'crawl_runs']) copy.prepare(`DELETE FROM ${t} WHERE site_id <> ?`).run(siteId);
    copy.prepare('DELETE FROM sites WHERE id <> ?').run(siteId);
    copy.exec('PRAGMA journal_mode = DELETE; VACUUM;');
    const n = copy.prepare('SELECT COUNT(*) AS n FROM events').get().n;
    return { n };
  } finally {
    copy.close();
  }
}

try {
  if (cmd === 'export') {
    if (password) assertStrongPassword(password);
    const [siteId, out] = [a, b];
    const { n } = extractSite(siteId);
    const bytes = new Uint8Array(gzipSync(readFileSync(tmp)));
    writeFileSync(out, password ? await encryptBytes(bytes, password) : bytes);
    log(`[片段] 已匯出 ${siteId}：${n} 筆，${(bytes.length / 1024 / 1024).toFixed(1)} MB${password ? '（已加密）' : ''}`);
  } else if (cmd === 'merge') {
    const bytes = new Uint8Array(readFileSync(a));
    const plain = isEncrypted(bytes) ? await decryptBytes(bytes, password ?? '') : bytes;
    writeFileSync(tmp, isGzip(plain) ? gunzipSync(plain) : plain);
    const db = openDb(config.dbFile);
    try {
      mergeSitesFrom(db, tmp, log);
    } finally {
      db.close();
    }
  } else {
    console.error('用法：node src/fragment.js export <網站id> <輸出檔> | merge <片段檔>');
    process.exitCode = 1;
  }
} finally {
  removeTmp();
}
