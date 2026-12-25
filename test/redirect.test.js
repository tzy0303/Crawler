// 轉址不能繞過「不連內網」：用兩台本機假伺服器模擬「外部網站」和「內網」。
// 本機位址平常本來就會被擋，所以測試把檢查換成「只有外部那台可以連」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { closeBrowser, fetchRendered } from '../src/core/browser.js';
import { fetchHtml, setUrlCheckForTest } from '../src/core/fetcher.js';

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
