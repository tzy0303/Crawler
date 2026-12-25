// 轉址不能繞過「不連內網」：用兩台本機假伺服器模擬「外部網站」和「內網」。
// 本機位址平常本來就會被擋，所以測試把檢查換成「只有外部那台可以連」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { closeBrowser, fetchRendered } from '../src/core/browser.js';
import { addBaseHref, fetchHtml, setUrlCheckForTest } from '../src/core/fetcher.js';

const SECRET = 'SECRET-INTERNAL';
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

async function fakeSites() {
  const internal = createServer((req, res) => res.end(SECRET));
  const inner = `http://127.0.0.1:${await listen(internal)}`;
  const html = (res, body) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(`<html><body>${body}</body></html>`); };
  const external = createServer((req, res) => {
    if (req.url === '/redirect') { res.writeHead(302, { Location: `${inner}/secret` }); return res.end(); } // 直接轉到內網
    if (req.url === '/moved') { res.writeHead(301, { Location: '/ok' }); return res.end(); } // 正常的轉址（外部 → 外部）
    if (req.url === '/hop') { res.writeHead(302, { Location: '/redirect' }); return res.end(); } // 先轉到自己，再轉到內網
    if (req.url === '/js') return html(res, '外部頁<script>location.href = "/redirect"</script>'); // JavaScript 跳到會轉址的頁
    return html(res, 'OK-EXTERNAL');
  });
  const port = String(await listen(external));
  setUrlCheckForTest(async (url) => {
    if (url.port !== port) throw Object.assign(new Error(`不允許連到內部網路位址：${url.host}`), { fatal: true });
  });
  return { site: `http://127.0.0.1:${port}`, close: () => { setUrlCheckForTest(null); internal.close(); external.close(); } };
}

test('一般抓取：每一次轉址都檢查，轉到內網就停', async () => {
  const { site, close } = await fakeSites();
  try {
    assert.match(await fetchHtml(`${site}/ok`, { minInterval: 0 }), /OK-EXTERNAL/);
    assert.match(await fetchHtml(`${site}/moved`, { minInterval: 0 }), /OK-EXTERNAL/);
    await assert.rejects(fetchHtml(`${site}/redirect`, { minInterval: 0 }), /內部網路/);
    await assert.rejects(fetchHtml(`${site}/hop`, { minInterval: 0 }), /內部網路/);
  } finally {
    close();
  }
});

const CHROME = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => existsSync(p));

test('瀏覽器抓取：HTTP 302 和 JavaScript 跳轉都不能把內網的內容帶回來', { skip: !CHROME && '這台電腦沒有 Chrome' }, async () => {
  const { site, close } = await fakeSites();
  const opts = { minInterval: 0, retries: 1, waitMs: 2000 };
  try {
    assert.match(await fetchRendered(`${site}/ok`, opts), /OK-EXTERNAL/); // 正常網頁照常可以抓
    assert.match(await fetchRendered(`${site}/moved`, opts), /OK-EXTERNAL/); // 正常的轉址照常可以跟
    for (const path of ['/redirect', '/hop', '/js']) {
      const got = await fetchRendered(`${site}${path}`, opts).catch((err) => err);
      assert.ok(!(typeof got === 'string' && got.includes(SECRET)), `${path} 讀到了內網的內容`);
    }
  } finally {
    close();
    await closeBrowser();
  }
});

test('IPv6 的 6to4、Teredo、IPv4 轉換位址裡藏的內網 IPv4 也擋', async () => {
  const { isPrivateAddress } = await import('../src/core/fetcher.js');
  for (const ip of ['2002:7f00:1::', '2002:a9fe:a9fe::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '::ffff:0:127.0.0.1']) assert.equal(isPrivateAddress(ip), true, ip);
  for (const ip of ['2002:808:808::1', '2001:4860:4860::8888', '::ffff:0:8.8.8.8']) assert.equal(isPrivateAddress(ip), false, ip);
});

test('轉址到不同路徑：頁面裡的相對連結和相對資源都以轉址後的網址為準', { skip: !CHROME && '這台電腦沒有 Chrome' }, async () => {
  const { createGenericAdapter } = await import('../src/adapters/generic.js');
  const links = [1, 2, 3].map((i) => `<li><a href="event/${i}">第 ${i} 場活動說明會</a></li>`).join('');
  const server = createServer((req, res) => {
    if (req.url === '/old/list') { res.writeHead(302, { Location: '/new/list' }); return res.end(); }
    if (req.url === '/new/list') { res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end(`<html><head><script src="app.js"></script></head><body><ul>${links}</ul></body></html>`); }
    if (req.url === '/new/app.js') { res.setHeader('content-type', 'text/javascript'); return res.end("document.addEventListener('DOMContentLoaded', () => document.body.insertAdjacentHTML('beforeend', '<p>JS-LOADED</p>'))"); }
    res.statusCode = 404; res.end('not found');
  });
  const site = `http://127.0.0.1:${await listen(server)}`;
  setUrlCheckForTest(async () => {});
  try {
    const listUrl = `${site}/old/list`;
    const check = (html, label) => {
      const { items } = createGenericAdapter({ id: 't', name: 't', listUrl }).parseList(html, listUrl);
      assert.deepEqual(items.map((i) => i.url).sort(), [1, 2, 3].map((i) => `${site}/new/event/${i}`), label);
    };
    const rendered = await fetchRendered(listUrl, { minInterval: 0, retries: 1, waitMs: 2000 });
    assert.match(rendered, /JS-LOADED/, '瀏覽器要從轉址後的路徑載入 app.js');
    check(rendered, '瀏覽器抓取');
    check(await fetchHtml(listUrl, { minInterval: 0 }), '一般抓取');
  } finally {
    setUrlCheckForTest(null);
    server.close();
    await closeBrowser();
  }
});

test('addBaseHref：插在 <head> 後面、原本有 <base> 不動、Big5 位元組不被改壞', () => {
  const big5 = Buffer.from([0xa4, 0xa4, 0xa4, 0xe5]); // 「中文」的 Big5
  const html = Buffer.concat([Buffer.from('<html><head><title>'), big5, Buffer.from('</title></head></html>')]);
  const out = addBaseHref(html, 'https://example.com/new/list');
  assert.equal(out.toString('latin1').indexOf('<head><base href="https://example.com/new/list">'), 6);
  assert.ok(out.includes(big5), 'Big5 位元組要原樣保留');
  const withBase = Buffer.from('<head><base href="/x/"></head>');
  assert.deepEqual(addBaseHref(withBase, 'https://example.com/y'), withBase);
  assert.match(addBaseHref(Buffer.from('<p>沒有 head</p>'), 'https://e.com/a?q="x"').toString(), /^<base href="https:\/\/e\.com\/a\?q=%22x%22">/);
});

test('DNS 換 IP：連線前查到外部、連線時才變成內網 IP，也要擋下；gzip／br 壓縮的網頁照常讀', async () => {
  const { setLookupForTest } = await import('../src/core/fetcher.js');
  const { gzipSync, brotliCompressSync } = await import('node:zlib');
  const page = Buffer.from('<html><body>OK-壓縮</body></html>');
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/gz') { res.setHeader('content-encoding', 'gzip'); return res.end(gzipSync(page)); }
    if (req.url === '/br') { res.setHeader('content-encoding', 'br'); return res.end(brotliCompressSync(page)); }
    res.end(`<html><body>HOST=${req.headers.host}</body></html>`);
  });
  const port = await listen(server);
  // 連線前的檢查一律放行（模擬第一次 DNS 回外部 IP）；連線時的 DNS 一律回本機
  setUrlCheckForTest(async () => {});
  const toLocal = (host, opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]);
  try {
    // 測試時先允許本機：確認真的是用這裡查到的 IP 連線，Host 也還是原本的網域
    setLookupForTest(toLocal, () => true);
    assert.match(await fetchHtml(`http://rebind.test:${port}/`, { minInterval: 0 }), new RegExp(`HOST=rebind.test:${port}`));
    assert.match(await fetchHtml(`http://rebind.test:${port}/gz`, { minInterval: 0 }), /OK-壓縮/);
    assert.match(await fetchHtml(`http://rebind.test:${port}/br`, { minInterval: 0 }), /OK-壓縮/);
    // 平常的判斷：連線時查到內網 IP 就不連，而且不重試（換一個網域名稱：同一個網域會重用上面已建立的連線，不會再查 DNS）
    setLookupForTest(toLocal, null);
    await assert.rejects(fetchHtml(`http://rebind2.test:${port}/`, { minInterval: 0 }), /內部網路位址：rebind2\.test（127\.0\.0\.1）/);
  } finally {
    setLookupForTest(null);
    setUrlCheckForTest(null);
    server.close();
  }
});

test('瀏覽器抓取：連線時 DNS 才變成內網 IP 也擋下（請求由程式代抓，用同一套連線檢查）', { skip: !CHROME && '這台電腦沒有 Chrome' }, async () => {
  const { setLookupForTest } = await import('../src/core/fetcher.js');
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<html><body>${SECRET} HOST=${req.headers.host}</body></html>`);
  });
  const port = await listen(server);
  const opts = { minInterval: 0, retries: 1, waitMs: 1000 };
  setUrlCheckForTest(async () => {});
  const toLocal = (host, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]);
  try {
    setLookupForTest(toLocal, () => true);
    assert.match(await fetchRendered(`http://rebind.test:${port}/`, opts), new RegExp(`HOST=rebind.test:${port}`));
    setLookupForTest(toLocal, null);
    const got = await fetchRendered(`http://rebind2.test:${port}/`, opts).catch((err) => err); // 新網域：不重用已建立的連線
    assert.ok(!(typeof got === 'string' && got.includes(SECRET)), '連線時查到內網 IP 還是讀到了內容');
  } finally {
    setLookupForTest(null);
    setUrlCheckForTest(null);
    server.close();
    await closeBrowser();
  }
});
