import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import beclass from '../src/adapters/beclass.js';
import { deriveCity, labelValues, normalizeName } from '../src/core/extract.js';
import { openDb } from '../src/core/store.js';
import { runCrawl } from '../src/core/crawler.js';
import { analyzeListPage, createGenericAdapter, normalizeDate } from '../src/adapters/generic.js';

const fixture = (f) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8');

test('beclass parseList', () => {
  const { items, totalPages } = beclass.parseList(fixture('beclass-list.html'));
  assert.equal(items.length, 20);
  assert.ok(totalPages > 1);
  for (const it of items) {
    assert.ok(it.name && it.url.startsWith('https://www.beclass.com/rid='));
    assert.ok(it.sourceId);
  }
  const withQuota = items.find((i) => '名額上限' in i.fields);
  assert.equal(typeof withQuota.fields['名額上限'], 'number');
});

test('beclass parseList：2026-11 改版後的列表', () => {
  const now = Date.parse('2026-11-15T12:00:00+08:00');
  const { items, totalPages } = beclass.parseList(fixture('beclass-list-2026-11.html'), '', { now });
  assert.equal(totalPages, 289);
  assert.equal(items.length, 7);
  const by = Object.fromEntries(items.map((i) => [i.sourceId, i]));
  assert.equal(by['31528f46af0483063394'].name, '南投縣115年國際身心障礙者日宣導活動親子手作體驗報名');
  assert.equal(by['31528f46af0483063394'].url, 'https://www.beclass.com/rid=31528f46af0483063394');
  assert.deepEqual(by['31528f46af0483063394'].fields, { 活動日期: '2026-11-22', 剩餘天數: 1.5, 報名狀態: '報名中' });
  assert.deepEqual(by['31528ef6ae990c0b3b26'].fields, { 報名狀態: '報名中' }); // 沒有日期
  assert.equal(by['31528fb6af993d848059'].fields['活動日期'], '2027-01-09'); // 跨年：網站有寫年份
  assert.equal(by['31528fb6af993d848059'].fields['剩餘天數'], 50.5);
  assert.equal(by['31528f26aed53c70c2ad'].fields['剩餘天數'], 3); // 只有「還有 3 天」標籤
  assert.equal(by['31528ed6ae6f3c0048d2'].fields['尚餘名額'], 8);
  assert.equal(by['30527da6a8e5c932382f'].fields['報名狀態'], '已截止'); // 截止日已過
  assert.equal(by['30527da6a8e5c9323999'].fields['報名狀態'], '已額滿');
  // 名額上限改版後拿不到：列為會變的欄位，舊資料不會因此被當成「修改」
  assert.ok(beclass.volatileFields.includes('名額上限'));
});

test('beclass parseDetail 抓到地點、類別、活動日期、說明', () => {
  const d = beclass.parseDetail(fixture('beclass-detail.html'));
  assert.match(d.name, /馬頭山/);
  assert.equal(d.fields['活動日期'], '2026-11-15');
  assert.deepEqual(d.fields['類別'], ['課程/講座']);
  assert.match(d.fields['地點'], /高雄市內門區/);
  assert.match(d.description, /^活動說明/);
});

test('normalizeName / deriveCity / labelValues', () => {
  assert.equal(normalizeName('  ＡＢＣ　活動  2026 '), 'ABC 活動 2026');
  assert.equal(deriveCity('845台灣高雄市內門區'), '高雄市');
  assert.equal(deriveCity('台北 大安森林公園'), '臺北市');
  assert.equal(deriveCity('Google Meet 線上'), '線上');
  assert.deepEqual(labelValues(['地點：台中', 'https://x.com', '時間: 10:00', '地點：別處']), { 地點: '台中', 時間: '10:00' });
});

test('通用 adapter：自動分析連結規則與分頁，解析列表', () => {
  const url = 'https://www.beclass.com/default.php?name=ShowList&op=ShowRegist&od=lastmod&page=1';
  const html = fixture('beclass-list.html');
  const { candidates, pageTemplate } = analyzeListPage(html, url);
  assert.equal(candidates[0].pattern, 'www.beclass.com/rid=*');
  assert.match(pageTemplate, /page=\{page\}$/);
  const ad = createGenericAdapter({ id: 'g', name: 'g', listUrl: pageTemplate, linkPattern: candidates[0].pattern });
  assert.equal(ad.listUrl(3).endsWith('page=3'), true);
  const { items } = ad.parseList(html, url);
  assert.equal(items.length, 20);
  assert.ok(items.every((i) => i.url.includes('/rid=')));
});

test('通用 adapter：卡片式連結取標題、去掉開頭日期；標籤去符號', () => {
  const html = `<ul>${[1, 2, 3].map((i) => `<li><a href="/event/${i}"><span>2026.10.3${i} - 2026.11.01</span><h3>2026.10.3${i} - 2026.11.01活動名稱${i}號</h3><p>東2館</p></a></li>`).join('')}</ul>`;
  const { candidates } = analyzeListPage(html, 'https://x.com/list');
  assert.equal(candidates[0].pattern, 'x.com/event/#');
  const ad = createGenericAdapter({ id: 'g', name: 'g', listUrl: 'https://x.com/list', linkPattern: candidates[0].pattern });
  assert.deepEqual(ad.parseList(html, 'https://x.com/list').items.map((i) => i.name), ['活動名稱1號', '活動名稱2號', '活動名稱3號']);
  assert.deepEqual(labelValues(['┃活動地點：華山']), { 活動地點: '華山' });
  assert.equal(normalizeDate('115年11月5日'), '2026-11-05');
});

test('通用 adapter：只填網址（雲端新增）時，抓取當下自動判斷連結規則與分頁', () => {
  const url = 'https://www.beclass.com/default.php?name=ShowList&op=ShowRegist&od=lastmod';
  const ad = createGenericAdapter({ id: 'g', name: 'g', listUrl: url });
  assert.equal(ad.listUrl(1), url);
  const { items, totalPages } = ad.parseList(fixture('beclass-list.html'), url);
  assert.equal(items.length, 20);
  assert.equal(totalPages, null);
  assert.match(ad.listUrl(2), /od=lastmod&page=2$/);
});

test('BeClass 列表頁 403 → 改讀官方 RSS：只新增，已存在的不判斷修改', async () => {
  const db = openDb(':memory:');
  const list = fixture('beclass-list.html');
  const detail = fixture('beclass-detail.html');
  const okFetch = async (url) => (url.includes('ShowList') ? (url.endsWith('page=1') ? list : '<html></html>') : detail);
  await runCrawl(db, beclass, { fetch: okFetch, log: () => {}, maxPages: 1, initialPages: 1 });
  const existing = beclass.parseList(list).items[0];
  const rss = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel>
    <item><title><![CDATA[${existing.name}]]></title><link>https://www.beclass.com/m/rid=${existing.sourceId}</link><Date>2099-01-01</Date></item>
    <item><title><![CDATA[ RSS 新活動 ]]></title><link>https://www.beclass.com/m/rid=abc123</link><Date>2026-12-01</Date></item>
  </channel></rss>`;
  const blocked = async (url) => {
    if (url.endsWith('backend.php')) return rss;
    throw new Error(`HTTP 403 ${url}`);
  };
  const r = await runCrawl(db, beclass, { fetch: blocked, log: () => {} });
  assert.equal(r.newCount, 1);
  assert.equal(r.updatedCount, 0);
  const row = db.prepare("SELECT url, fields_json FROM events WHERE name = 'RSS 新活動'").get();
  assert.equal(row.url, 'https://www.beclass.com/rid=abc123');
  assert.equal(JSON.parse(row.fields_json)['活動日期'], '2026-12-01');
});

test('IT 邦幫忙：同主題同作者合成一筆，最新一篇換了才算更新', async () => {
  const { groupByTopic, parseArticle } = await import('../src/adapters/ithelp.js');
  const html = `<div class="qa-header"><h2 class="qa-header__title"> Day 30｜完整展示 </h2>
    <a href="https://ithelp.ithome.com.tw/tags/articles/%E9%9B%BB%E5%BD%B1" class="tag qa-header__tagList">電影收藏</a>
    <a class="qa-header__info-person">ppp</a><a title="2026-11-01 21:47:56" class="qa-header__info-time">x</a></div>`;
  const a = parseArticle(html, 'https://ithelp.ithome.com.tw/articles/3');
  assert.equal(a.topic, '電影收藏');
  assert.equal(a.time, '2026-11-01 21:47:56');
  const arts = [a, { ...a, url: 'u2', title: 'Day 29｜測試', time: '2026-10-31 20:00:00' }, { ...a, author: '別人', title: 'Python 入門', time: '2026-11-01' }];
  const items = groupByTopic(arts);
  assert.equal(items.length, 2);
  const g = items.find((i) => i.name === '電影收藏（ppp）');
  assert.equal(g.fields['進度'], 'Day 30');
  assert.equal(g.fields['本次看到篇數'], 2);
  assert.match(g.url, /tags\/articles/);

  const db = openDb(':memory:');
  let batch = [g];
  const ad = { id: 'ithelp', name: 'i', baseUrl: 'x', volatileFields: ['本次看到篇數'], collect: async () => batch };
  await runCrawl(db, ad, { log: () => {} });
  batch = [{ ...g, fields: { ...g.fields, 本次看到篇數: 1 } }];
  assert.equal((await runCrawl(db, ad, { log: () => {} })).updatedCount, 0);
  batch = [{ ...g, fields: { ...g.fields, 最新一篇: 'Day 31｜新文章', 進度: 'Day 31' } }];
  assert.equal((await runCrawl(db, ad, { log: () => {} })).updatedCount, 1);
});

test('自訂網站：網址當 ID，去掉追蹤參數', async () => {
  const { urlSourceId } = await import('../src/adapters/generic.js');
  assert.equal(urlSourceId('https://www.accupass.com/event/123?utm_source=x&b=2&a=1#top'), 'www.accupass.com/event/123?a=1&b=2');
  assert.equal(urlSourceId('https://x.com/e/9/'), urlSourceId('https://x.com/e/9'));
});

test('真人驗證頁：驗證頁判斷為是；正常大頁面帶 reCAPTCHA 表單不算', async () => {
  const { isChallenge } = await import('../src/core/challenge.js');
  assert.equal(isChallenge('<html><head><title>Just a moment...</title></head><body><script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script><div class="cf-turnstile"></div></body></html>', 403), true);
  assert.equal(isChallenge('<html><title>請稍候</title><div class="g-recaptcha"></div></html>', 200), true);
  const bigForm = `<html><title>活動報名</title><div class="g-recaptcha"></div>${'<p>活動內容</p>'.repeat(5000)}</html>`;
  assert.equal(isChallenge(bigForm, 200), false);
  assert.equal(isChallenge('<html><title>活動列表</title></html>', 200), false);
  // 104 實際的驗證頁：403、幾 KB、cf_chl_opt
  assert.equal(isChallenge('<html><title>Just a moment...</title><script>window._cf_chl_opt={cvId:"3"};</script><script src="https://challenges.cloudflare.com/x.js"></script></html>', 403), true);
  // iThome 實際的文章頁：47 KB 正常內容，留言區載入 Turnstile → 不算
  const article = `<html><title>文章 - iT 邦幫忙</title><script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>${'<p>內容</p>'.repeat(4000)}</html>`;
  assert.equal(isChallenge(article, 200), false);
});

test('詳細頁遇到真人驗證：整個網站這次停下，不再抓後面的詳細頁，已抓的保留', async () => {
  const { challengeError } = await import('../src/core/challenge.js');
  const db = openDb(':memory:');
  const list = fixture('beclass-list.html');
  const items = beclass.parseList(list).items;
  assert.ok(items.length >= 3);
  let detailCalls = 0;
  const fetch = async (url) => {
    if (url.includes('ShowList')) return url.endsWith('page=1') ? list : '<html></html>';
    detailCalls++;
    if (detailCalls === 2) throw challengeError(url);
    return fixture('beclass-detail.html');
  };
  await assert.rejects(runCrawl(db, beclass, { fetch, log: () => {}, maxPages: 1, initialPages: 1 }), (e) => e.challenge === true);
  assert.equal(detailCalls, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
  const run = db.prepare('SELECT status, error FROM crawl_runs ORDER BY id DESC LIMIT 1').get();
  assert.equal(run.status, 'failed');
  assert.match(run.error, /真人驗證/);
});

test('列表頁遇到真人驗證、網站有官方 RSS → 改讀 RSS', async () => {
  const { challengeError } = await import('../src/core/challenge.js');
  const db = openDb(':memory:');
  const rss = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel>
    <item><title><![CDATA[ RSS 活動 ]]></title><link>https://www.beclass.com/m/rid=xyz789</link><Date>2026-12-01</Date></item>
  </channel></rss>`;
  const fetch = async (url) => { if (url.endsWith('backend.php')) return rss; throw challengeError(url); };
  const r = await runCrawl(db, beclass, { fetch, log: () => {} });
  assert.equal(r.newCount, 1);
});

test('通用網站：詳細頁有 JSON-LD 活動資料就只用它，側欄推薦、客服資訊的「標籤：值」不當欄位', () => {
  const a = createGenericAdapter({ id: 'x', name: 'x', listUrl: 'https://example.com/' });
  const ld = { '@type': 'Event', startDate: '2026-12-11T10:00', endDate: '2026-12-13', organizer: { name: '甲單位' },
    location: { name: '松山文創園區', address: '台北市信義區光復南路133號' } };
  const html = `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head>
    <body><main><p>活動介紹很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長很長</p>
    <p>草山冬日採集：香料耶誕花圈</p><p>Email：service@example.com</p></main></body></html>`;
  assert.deepEqual(a.parseDetail(html).fields,
    { 日期: '2026-12-11', 結束日期: '2026-12-13', 主辦單位: '甲單位', 地點: '松山文創園區（台北市信義區光復南路133號）' });
  // 沒有 JSON-LD → 照舊從頁面文字抽
  const plain = '<html><body><main><p>這是一段夠長的活動介紹文字，這是一段夠長的活動介紹文字，這是一段夠長的活動介紹文字</p><p>費用：500 元</p></main></body></html>';
  assert.equal(a.parseDetail(plain).fields['費用'], '500 元');
});

test('ACCUPASS：讀網站地圖最近幾天新建的活動，用活動頁資料，只留北部', async () => {
  const { createAccupassAdapter, parseSitemap, sinceStamp } = await import('../src/adapters/accupass.js');
  const xml = `<urlset><url><loc><![CDATA[https://www.accupass.com/event/2612151659473174136000]]></loc><lastmod>2026-12-15</lastmod></url>
    <url><loc><![CDATA[https://www.accupass.com/event/2612141200000000000001]]></loc></url>
    <url><loc><![CDATA[https://www.accupass.com/event/2611011200000000000002]]></loc></url>
    <url><loc><![CDATA[https://www.accupass.com/go/readbooks]]></loc></url></urlset>`;
  assert.deepEqual(parseSitemap(xml).map((e) => e.created), ['261215', '261214', '261101']);
  const now = Date.parse('2026-12-16T10:00:00+08:00');
  assert.equal(sinceStamp(3, now), '261213');
  const page = (title, city) => `<html><head><meta property="og:title" content="${title} | ACCUPASS 活動通">
    <script type="application/ld+json">${JSON.stringify({ '@type': 'Event', startDate: '2026-12-20', location: { name: '場地', address: `${city}某路1號` } })}</script></head><body></body></html>`;
  const pages = { '2612151659473174136000': page('台北講座', '臺北市大安區'), '2612141200000000000001': page('台南市集', '臺南市中西區') };
  const fetched = [];
  const a = createAccupassAdapter({ id: 'accupass-com', name: 'ACCUPASS', listUrl: 'https://www.accupass.com/' });
  const items = await a.collect({ now, sinceDays: 3, fetchSitemap: async () => xml,
    fetch: async (u) => { fetched.push(u); return pages[u.match(/\d+$/)[0]]; } });
  assert.equal(fetched.length, 2); // 11/01 建立的太舊，不讀
  assert.deepEqual(items.map((x) => [x.name, x.sourceId, x.fields['日期']]),
    [['台北講座', 'www.accupass.com/event/2612151659473174136000', '2026-12-20']]); // 臺南不是北部
});
