import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upsertEvent } from '../src/core/differ.js';
import { openDb } from '../src/core/store.js';
import { runCrawl } from '../src/core/crawler.js';
import { createMail104Adapter, parseJobMail } from '../src/adapters/mail104.js';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MAIL_HTML = `<html><body><table>
  <tr><td>您訂閱的「行銷企劃」有 2 個新職缺</td></tr>
  <tr><td><table><tr><td>
    <a href="https://www.104.com.tw/job/7abcd?jobsource=mail_alert">行銷企劃專員</a><br>
    <a href="https://www.104.com.tw/company/1a2b3c">好棒棒股份有限公司</a><br>
    台北市大安區 | 經歷不拘 | 大學<br>月薪 35,000~45,000元<br>
    <a href="https://www.104.com.tw/job/7abcd?jobsource=mail_apply">立即應徵</a>
  </td></tr></table></td></tr>
  <tr><td><table><tr><td>
    <a href="https://click.example.com/r?u=https%3A%2F%2Fwww.104.com.tw%2Fjob%2F8efgh%3Fjobsource%3Dmail">數位行銷企劃</a>
    <p>高雄市前鎮區</p><p>2年以上</p><p>待遇面議</p><p>某某企業社</p>
  </td></tr></table></td></tr>
</table></body></html>`;

test('104 通知信：解析職缺、公司、地區、薪資、經歷、學歷', () => {
  const items = parseJobMail(MAIL_HTML, { date: '2026-11-01T01:00:00Z', subject: '104 職缺通知' });
  assert.equal(items.length, 2);
  assert.ok(items.every((i) => i.fields['發送者'] === '系統')); // 104 系統自動寄的通知
  const [a, b] = items;
  assert.equal(a.name, '行銷企劃專員｜好棒棒股份有限公司');
  assert.equal(a.url, 'https://www.104.com.tw/job/7abcd');
  assert.equal(a.fields['工作地點'], '台北市大安區');
  assert.equal(a.fields['經歷'], '經歷不拘');
  assert.equal(a.fields['學歷'], '大學');
  assert.equal(a.fields['薪資'], '月薪 35,000~45,000元');
  assert.equal(a.fields['通知日期'], '2026-11-01');
  assert.equal(b.sourceId, '8efgh'); // 追蹤轉址裡編碼過的連結也找得到
  assert.equal(b.name, '數位行銷企劃｜某某企業社');
  assert.equal(b.fields['薪資'], '待遇面議');
  assert.equal(b.fields['經歷'], '2年以上');
});

test('collect 型來源（通知信）：新增 → 同一職缺改薪資算修改，通知日期變動不算', async () => {
  const db = openDb(':memory:');
  let batch = [{ name: '工程師｜A 公司', url: 'u', sourceId: '1', fields: { 薪資: '月薪 4萬', 工作地點: '新竹市', 通知日期: '2026-11-01' } }];
  const adapter = { id: 'mail104', name: 'm', baseUrl: 'x', volatileFields: ['通知日期'], collect: async () => batch };
  const r1 = await runCrawl(db, adapter, { log: () => {} });
  assert.equal(r1.newCount, 1);
  batch = [{ ...batch[0], fields: { ...batch[0].fields, 通知日期: '2026-11-02' } }];
  assert.equal((await runCrawl(db, adapter, { log: () => {} })).updatedCount, 0);
  batch = [{ ...batch[0], fields: { ...batch[0].fields, 薪資: '月薪 5萬' } }];
  assert.equal((await runCrawl(db, adapter, { log: () => {} })).updatedCount, 1);
  assert.equal(JSON.parse(db.prepare('SELECT fields_json FROM events').get().fields_json)['縣市'], '新竹市');
});

test('104 通知信：讀 mail 資料夾裡的 .eml', async () => {
  const dir = new URL('./fixtures/_mail/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const eml = [
    'From: 104人力銀行 <noreply@104.com.tw>',
    'To: me@example.com',
    'Subject: =?UTF-8?B?' + Buffer.from('104 職缺通知').toString('base64') + '?=',
    'Date: Sat, 31 Oct 2026 23:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(MAIL_HTML).toString('base64'),
  ].join('\r\n');
  writeFileSync(new URL('job.eml', dir), eml);
  try {
    const ad = createMail104Adapter({}, { mailDir: fileURLToPath(dir) });
    assert.equal(ad.configured, true);
    const items = await ad.collect({ isFirstRun: true, log: () => {} });
    assert.deepEqual(items.map((i) => i.sourceId).sort(), ['7abcd', '8efgh']);
    assert.equal(items.find((i) => i.sourceId === '7abcd').fields['通知日期'], '2026-11-01');
  } finally {
    unlinkSync(new URL('job.eml', dir));
  }
});

test('104 企業邀請信：標籤一行、值一行的固定欄位；沒寫地點不亂猜', () => {
  const html = `<table><tr><td><a href="https://www.104.com.tw/company/abc">某某科技有限公司</a></td></tr>
    <tr><td><a href="https://www.104.com.tw/job/xyz9?jobsource=vip">後端工程師</a></td></tr>
    <tr><td>工作介紹</td></tr><tr><td>我們在臺北城深耕多年，歡迎加入</td></tr>
    <tr><td>職務類別</td></tr><tr><td>軟體工程師、後端工程師</td></tr>
    <tr><td>工作待遇</td></tr><tr><td>月薪 50,000~70,000元</td></tr>
    <tr><td>上班地點</td></tr><tr><td>新北市板橋區文化路一段</td></tr>
    <tr><td>休假制度</td></tr><tr><td>週休二日</td></tr></table>`;
  const [job] = parseJobMail(html, { subject: '【某某科技有限公司】發給您的【詢問意願】' });
  assert.equal(job.name, '後端工程師｜某某科技有限公司');
  assert.equal(job.fields['職務類別'], '軟體工程師、後端工程師');
  assert.equal(job.fields['薪資'], '月薪 50,000~70,000元');
  assert.equal(job.fields['工作地點'], '新北市板橋區文化路一段');
  assert.equal(job.fields['休假制度'], '週休二日');
  assert.equal(job.fields['發送者'], '企業');

  const noPlace = html.replace(/<tr><td>上班地點.*?文化路一段<\/td><\/tr>/, '');
  assert.equal(parseJobMail(noPlace, {})[0].fields['工作地點'], undefined);
});

test('mail104：MAIL104_CONFIGURED 只影響「已設定」顯示，不會沒有密碼也去登入信箱', () => {
  const empty = fileURLToPath(new URL('./fixtures/', import.meta.url));
  assert.equal(createMail104Adapter({}, { mailDir: empty }).configured, false);
  assert.equal(createMail104Adapter({ MAIL104_CONFIGURED: 'true' }, { mailDir: empty }).configured, true);
  assert.equal(createMail104Adapter({ MAIL104_CONFIGURED: 'false' }, { mailDir: empty }).configured, false);
});

test('104 配對日報：所有職缺在同一個表格、一個欄位一列，也要抓到公司和地點', () => {
  const job = (id, title, company, info, salary) => `
    <tr><td><a href="https://www.104.com.tw/job/${id}?jobsource=match_mail">${title}</a></td></tr>
    <tr><td><a href="https://www.104.com.tw/company/c${id}?jobsource=match_mail">${company}</a></td></tr>
    <tr><td>${info}</td></tr>
    <tr><td>【工作內容】負責系統開發，熟悉大學以上程度的資料結構</td></tr>
    <tr><td>${salary}</td></tr>
    <tr><td><a href="https://104app.onelink.me/x/apply?af_r=https://www.104.com.tw/job/${id}?apply=form">我要應徵</a></td></tr>`;
  const html = `<table><tbody>
    <tr><td><a href="https://pda.104.com.tw/work/mate/list/x">更多</a></td></tr>
    ${job('aaa1', '後端工程師', '甲科技股份有限公司', '台北市中山區 | 經歷不拘 | 專科 | 軟體業', '年薪 600,000~900,000元')}
    ${job('bbb2', '韌體工程師', '乙工業有限公司', '新竹市|3年以上|大學以上', '待遇面議')}
  </tbody></table>`;
  const items = parseJobMail(html, { subject: '配對日報' });
  assert.deepEqual(items.map((i) => i.name), ['後端工程師｜甲科技股份有限公司', '韌體工程師｜乙工業有限公司']);
  assert.equal(items[0].fields['工作地點'], '台北市中山區');
  assert.equal(items[0].fields['學歷'], '專科');
  assert.equal(items[0].fields['薪資'], '年薪 600,000~900,000元');
  assert.equal(items[1].fields['工作地點'], '新竹市');
  assert.equal(items[1].fields['經歷'], '3年以上');
  assert.equal(items[1].fields['薪資'], '待遇面議');
});

test('104 通知信：「我要應徵」按鈕不是職缺；標題含「儲存」也不會被當成按鈕', () => {
  const html = `<table>
    <tr><td><a href="https://www.104.com.tw/job/aaa1">前端工程師</a></td></tr>
    <tr><td><a href="https://www.104.com.tw/job/aaa1?apply=1">我要應徵</a></td></tr>
    <tr><td><a href="https://www.104.com.tw/job/7mk9q">Product Developer (Linux Kernel 儲存系統軟體開發)</a></td></tr>
    <tr><td><a href="https://www.104.com.tw/job/7mk9q?apply=1">我要應徵</a></td></tr>
    <tr><td><a href="https://www.104.com.tw/job/aaa1">查看更多</a></td></tr></table>`;
  const items = parseJobMail(html, {});
  assert.deepEqual(items.map((i) => i.name), ['前端工程師', 'Product Developer (Linux Kernel 儲存系統軟體開發)']);
});

test('104：同公司同名稱每一天收到就 +1（沒改也算、同一天好幾封只算一次），有改的記下改哪；換編號仍是同一筆', () => {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO sites (id, name, base_url) VALUES ('mail104', '104', 'https://www.104.com.tw')").run();
  const { volatileFields: volatile, sequence } = createMail104Adapter({});
  const job = (at, { id = 'abc', 薪資 = '月薪 4萬' } = {}) => ({ name: '後端工程師｜甲公司', url: `https://www.104.com.tw/job/${id}`, sourceId: id,
    fields: { 公司: '甲公司', 發送者: '系統', 薪資, 通知日期: at.slice(0, 10), 通知時間: at, 信件主旨: `${at}的配對日報` } });
  const up = (j) => upsertEvent(db, 'mail104', j, { volatile, sequence });
  assert.equal(up(job('2026-12-01 08:00')), 'new');
  assert.equal(up(job('2026-12-01 08:00')), 'same');                     // 同一封信重讀
  assert.equal(up(job('2026-12-01 20:00')), 'same');                     // 同一天第二封不算
  assert.equal(up(job('2026-12-02 07:00')), 'updated');                  // 隔天，沒改也算
  assert.equal(up(job('2026-12-03 08:00', { 薪資: '月薪 5萬' })), 'updated'); // 改了薪資
  assert.equal(up(job('2026-12-04 08:00', { id: 'xyz', 薪資: '月薪 5萬' })), 'updated'); // 104 重開換了編號
  assert.equal(up(job('2026-12-03 09:00')), 'same');                     // 較舊的信
  const ev = db.prepare('SELECT * FROM events').all();
  assert.equal(ev.length, 1);
  assert.equal(JSON.parse(ev[0].fields_json)['通知次數'], 4);
  assert.equal(ev[0].created_at, '2026-12-01 08:00:00');
  assert.equal(ev[0].updated_at, '2026-12-04 08:00:00');
  const hist = db.prepare('SELECT changed_at, changes_json FROM event_history ORDER BY id').all()
    .map((r) => [r.changed_at, JSON.parse(r.changes_json)]);
  assert.deepEqual(hist, [
    ['2026-12-02 07:00:00', { 通知日期: { from: '2026-12-01', to: '2026-12-02' } }],
    ['2026-12-03 08:00:00', { 通知日期: { from: '2026-12-02', to: '2026-12-03' }, 薪資: { from: '月薪 4萬', to: '月薪 5萬' } }],
    ['2026-12-04 08:00:00', { 通知日期: { from: '2026-12-03', to: '2026-12-04' } }],
  ]);
});
