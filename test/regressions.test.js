// 2026-12-25 獨立檢查找到的問題（和前後端版同名的程式一起修）：每一項一個測試（修正前的程式都會失敗）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { simpleParser } from 'mailparser';
import { ldDate, normalizeDate } from '../src/adapters/generic.js';
import { createMail104Adapter, mailDate, parseJobMail } from '../src/adapters/mail104.js';
import { runCrawl } from '../src/core/crawler.js';
import { upsertEvent } from '../src/core/differ.js';
import { deriveArea } from '../src/core/extract.js';
import { openDb } from '../src/core/store.js';

test('104：信件 Date 壞掉時不用 mailparser 填的「現在」，改用 IMAP 收信時間；都沒有就是沒日期', async () => {
  const body = 'Content-Type: text/html\r\n\r\n<a href="https://www.104.com.tw/job/abc12">工程師</a>';
  const bad = `From: a@104.com.tw\r\nDate: not a real date\r\n${body}`;
  const parsed = await simpleParser(bad);
  const received = new Date('2026-12-20T01:00:00Z');
  assert.equal(mailDate(bad, parsed, received).toISOString(), received.toISOString());
  assert.equal(mailDate(bad, parsed), null);
  const good = `From: a@104.com.tw\r\nDate: Thu, 24 Dec 2026 08:00:00 +0800 (CST)\r\n${body}`;
  assert.equal(mailDate(Buffer.from(good), await simpleParser(good), received).toISOString(), '2026-12-24T00:00:00.000Z');
});

test('104：沒有日期的通知不會洗掉已經記下的通知日期和次數', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO sites (id, name, base_url) VALUES ('mail104', '104', 'https://www.104.com.tw')").run();
  const { volatileFields: volatile, sequence } = createMail104Adapter({});
  const up = (fields) => upsertEvent(db, 'mail104', { name: '後端工程師｜甲公司', url: 'https://www.104.com.tw/job/abc', sourceId: 'abc',
    fields: { 公司: '甲公司', ...fields } }, { volatile, sequence });
  assert.equal(up({ 通知日期: '2026-12-01', 通知時間: '2026-12-01 08:00' }), 'new');
  assert.equal(up({ 通知日期: '2026-12-02', 通知時間: '2026-12-02 08:00' }), 'updated');
  assert.equal(up({}), 'same'); // 沒日期
  assert.equal(up({}), 'same');
  const f = JSON.parse(db.prepare("SELECT fields_json FROM events WHERE site_id = 'mail104'").get().fields_json);
  assert.equal(f['通知日期'], '2026-12-02');
  assert.equal(f['通知次數'], 2);
  assert.equal(up({ 通知日期: '2026-12-02', 通知時間: '2026-12-02 20:00' }), 'same');
});

test('抓不到資料不能顯示「完成」：列表 0 筆、詳細頁全部被擋都標成失敗', async () => {
  const site = { id: 'demo', name: 'Demo', baseUrl: 'https://x.test', listUrl: (p) => `https://x.test/list?page=${p}`, parseDetail: () => ({ fields: {} }) };
  const list = (n) => () => ({ items: Array.from({ length: n }, (_, i) => ({ name: `活動${i}`, url: `https://x.test/e/${i}`, sourceId: `e${i}`, fields: {} })), totalPages: 1 });
  const status = (db) => db.prepare('SELECT status FROM crawl_runs ORDER BY id DESC').get().status;

  let db = openDb(':memory:');
  await assert.rejects(runCrawl(db, { ...site, parseList: list(0) }, { fetch: async () => '<html></html>', log: () => {} }), /沒有解析到任何活動/);
  assert.equal(status(db), 'failed');

  db = openDb(':memory:');
  const blocked = async (url) => { if (url.includes('/e/')) throw new Error(`HTTP 403 ${url}`); return '<html></html>'; };
  await assert.rejects(runCrawl(db, { ...site, parseList: list(5) }, { fetch: blocked, log: () => {} }), /詳細頁全部抓取失敗/);
  assert.equal(status(db), 'failed');
});

test('解析：電話、IP、不存在的日期不算日期；JSON-LD 時間換算成台灣日期', () => {
  assert.equal(normalizeDate('客服 0800-12-3456'), null);
  assert.equal(normalizeDate('2026-13-45'), null);
  assert.equal(normalizeDate('IP 192.168.1.1'), null);
  assert.equal(normalizeDate('2026-02-30 或 2026-03-01'), '2026-03-01');
  assert.equal(normalizeDate('115年11月5日'), '2026-11-05');
  assert.equal(ldDate('2026-12-31T16:00:00Z'), '2027-01-01');
  assert.equal(ldDate('2026-12-31T23:00:00+08:00'), '2026-12-31');
  assert.equal(ldDate('2027/1/5 10:00'), '2027-01-05');
});

test('解析：科學園區不是鄉鎮市區；縣市和區中間有空白也認得；學校名稱不是學歷', () => {
  assert.equal(deriveArea('新竹市科學園區研發六路'), '新竹市');
  assert.equal(deriveArea('臺北市 中正區重慶南路'), '臺北市中正區');
  assert.equal(deriveArea('桃園市桃園區中正路'), '桃園市桃園區');
  const html = '<table><tr><td><div><a href="https://www.104.com.tw/job/abc12">研究助理</a></div><div>國立陽明交通大學 | 月薪 4萬 | 大學以上</div></td></tr></table>';
  const { fields } = parseJobMail(html)[0];
  assert.equal(fields['學歷'], '大學以上');
  assert.equal(fields['公司'], '國立陽明交通大學');
});

test('下載 CSV：= + - @ 開頭的內容加上 \'，用 Excel 開時不會被當成公式', () => {
  const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const fn = src.match(/function csvCell\(v\) \{[\s\S]*?\r?\n\}/);
  assert.ok(fn, 'public/app.js 要有 csvCell');
  const csvCell = new Function(`${fn[0]}; return csvCell;`)();
  assert.equal(csvCell('=HYPERLINK("http://evil")'), '"\'=HYPERLINK(""http://evil"")"');
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('普通文字'), '普通文字');
});

test('測試資料裡沒有金鑰字串', () => {
  const dir = new URL('./fixtures/', import.meta.url);
  // 只看檔案（其他測試會在這裡留下暫存資料夾）
  for (const e of readdirSync(dir, { withFileTypes: true }).filter((x) => x.isFile())) {
    assert.doesNotMatch(readFileSync(new URL(e.name, dir), 'utf8'), /AIza[0-9A-Za-z_-]{20,}/, e.name);
  }
});
