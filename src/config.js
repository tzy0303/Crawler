// 設定與日誌：讀 config.json（環境變數優先），日誌寫到資料庫旁邊的 logs/ 資料夾
import { readFileSync, appendFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { taipeiTime } from './shared/time.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const raw = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
export const config = {
  ...raw,
  crawlTime: process.env.CRAWL_TIME ?? raw.crawlTime ?? '06:00',
  dbFile: resolve(ROOT, process.env.DB_FILE ?? raw.dbFile ?? 'data/crawler.db'),
  sitesFile: resolve(ROOT, process.env.SITES_FILE ?? raw.sitesFile ?? 'sites.json'),
};

const LOG_DIR = join(dirname(config.dbFile), 'logs');
const LOG_FILE_RE = /^\d{4}-\d{2}\.log$/; // 每個月一個檔：2026-12.log
const KEEP_MONTHS = 12;

/**
 * 刪掉 dir 裡 keepMonths 個月以前的月日誌。
 * month：目前月份 "YYYY-MM"；保留這個月和前 keepMonths - 1 個月。
 * @returns 刪掉的檔名
 */
export function pruneLogs(dir, month, keepMonths = KEEP_MONTHS) {
  const [y, m] = month.split('-').map(Number);
  const oldest = new Date(Date.UTC(y, m - 1 - (keepMonths - 1), 1)).toISOString().slice(0, 7);
  const removed = readdirSync(dir).filter((f) => LOG_FILE_RE.test(f) && f.slice(0, 7) < oldest);
  for (const f of removed) unlinkSync(join(dir, f));
  return removed;
}

let pruned = false; // 每次執行只清一次
/** 印到畫面，也寫進 logs/YYYY-MM.log（保留 12 個月） */
export function log(msg) {
  const line = `${taipeiTime()} ${msg}`;
  console.log(line);
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    if (!pruned) {
      pruned = true;
      pruneLogs(LOG_DIR, line.slice(0, 7));
    }
    appendFileSync(join(LOG_DIR, `${line.slice(0, 7)}.log`), line + '\n');
  } catch {
    // 寫日誌失敗不影響爬蟲
  }
}
