import dns from 'node:dns';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { challengeError, isChallenge } from './challenge.js';

// 誠實標明是爬蟲，不偽裝成瀏覽器；網站擋了就是擋了，不繞過
export const UA = 'SiteUpdateWatcher/1.0';
const MAX_BYTES = 10 * 1024 * 1024; // 一頁最多 10 MB
const MAX_REDIRECTS = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequestAt = 0;

/**
 * IPv6 位址 → 8 個 16 位元數字；格式不對回傳 null。
 * 也接受結尾是 IPv4 的寫法（::ffff:127.0.0.1）。
 */
function expandIPv6(ip) {
  let s = ip.toLowerCase().replace(/%.*$/, ''); // 去掉 %eth0 之類的介面名稱
  const dotted = s.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number);
    s = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (x) => (x ? x.split(':') : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 1 ? fill !== 0 : fill < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? fill : 0).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

const v4FromGroups = (hi, lo) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;

/**
 * 內部網路、本機、雲端主機資訊服務等位址：爬蟲不能連（避免被當成跳板探測內網，SSRF）。
 * IPv6 裡藏著 IPv4 的寫法也要擋：Node 會把網址裡的 [::ffff:127.0.0.1] 改寫成 [::ffff:7f00:1]，
 * 只認點分格式的話這類位址會被放行。
 */
export function isPrivateAddress(ip) {
  const v4 = ip.match(/^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i);
  if (v4) {
    const [a, b, c] = v4.slice(1).map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 // 本機、私有、多播與保留
      || (a === 100 && b >= 64 && b <= 127) // 電信業者 NAT
      || (a === 169 && b === 254) // link-local（雲端主機資訊服務 169.254.169.254）
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0 && c === 0)
      || (a === 198 && (b === 18 || b === 19))
      || ip.endsWith('168.63.129.16'); // Azure 主機服務（GitHub Actions 跑在 Azure）
  }
  const g = expandIPv6(ip);
  if (!g) return true; // 看不懂的位址一律不連
  // ::ffff:a.b.c.d（IPv4 對應）、::a.b.c.d（舊式 IPv4 相容，也涵蓋 :: 和 ::1）：用 IPv4 的規則判斷
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return isPrivateAddress(v4FromGroups(g[6], g[7]));
  // ::ffff:0:a.b.c.d（IPv4 轉換位址）：一樣看裡面的 IPv4
  if (g.slice(0, 4).every((x) => x === 0) && g[4] === 0xffff && g[5] === 0) return isPrivateAddress(v4FromGroups(g[6], g[7]));
  // 2002::/16（6to4）：第 2、3 組就是 IPv4
  if (g[0] === 0x2002) return isPrivateAddress(v4FromGroups(g[1], g[2]));
  // 2001:0::/32（Teredo）：裡面的 IPv4 經過編碼，不好確認，一律不連
  if (g[0] === 0x2001 && g[1] === 0) return true;
  // 64:ff9b::a.b.c.d（NAT64 轉 IPv4）：一樣看裡面的 IPv4；64:ff9b:1::/48 是內部專用的 NAT64
  if (g[0] === 0x64 && g[1] === 0xff9b) {
    if (g[2] === 1) return true;
    if (g.slice(2, 6).every((x) => x === 0)) return isPrivateAddress(v4FromGroups(g[6], g[7]));
  }
  return (g[0] & 0xfe00) === 0xfc00 // fc00::/7 私有
    || (g[0] & 0xffc0) === 0xfe80 // fe80::/10 link-local
    || (g[0] & 0xffc0) === 0xfec0 // fec0::/10 舊式 site-local
    || (g[0] & 0xff00) === 0xff00; // ff00::/8 多播
}

export async function assertPublicUrl(url) {
  if (!/^https?:$/.test(url.protocol)) throw Object.assign(new Error(`只能抓 http/https 網址：${url.href}`), { fatal: true });
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.some(isPrivateAddress)) {
    throw Object.assign(new Error(`不允許連到內部網路位址：${url.hostname}`), { fatal: true });
  }
}

/**
 * 連線前的網址檢查。一般抓取和瀏覽器抓取都用這個；平常就是 assertPublicUrl。
 * 測試要用本機假伺服器模擬「外部網站」和「內網」時，才用 setUrlCheckForTest 換掉。
 */
let urlCheck = assertPublicUrl;
export const checkUrl = (url) => urlCheck(url);
export function setUrlCheckForTest(fn) {
  urlCheck = fn ?? assertPublicUrl;
}

export const MAX_REDIRECT_HOPS = MAX_REDIRECTS;

/**
 * 真正連線時用的 DNS 查詢：查到的位址只要有一個是內網就不連（擋 DNS rebinding）。
 * checkUrl 是連線前先查一次；如果對方的 DNS 第一次回外部 IP、連線時改回內網 IP，
 * 就是在這裡擋下。連線用的就是這裡檢查過的 IP，不會再查第三次。
 * 網址直接寫 IP 的不會經過這裡（Node 不查 DNS），那種情況 checkUrl 已經檢查過。
 */
let resolveHost = dns.lookup;
let addressAllowed = (ip) => !isPrivateAddress(ip);
export function safeLookup(hostname, options, callback) {
  resolveHost(hostname, { ...options, all: true }, (err, list) => {
    if (err) return callback(err);
    const bad = list.find((a) => !addressAllowed(a.address));
    if (bad) return callback(Object.assign(new Error(`不允許連到內部網路位址：${hostname}（${bad.address}）`), { fatal: true }));
    if (options?.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}
/** 測試用：換掉連線時的 DNS 查詢和位址判斷（傳 null 還原） */
export function setLookupForTest(resolver, allowed) {
  resolveHost = resolver ?? dns.lookup;
  addressAllowed = allowed ?? ((ip) => !isPrivateAddress(ip));
}

const DECODERS = { gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };

/**
 * 發出一個 GET（不跟轉址），回傳和 fetch 的 Response 用法相同的部分：status、ok、url、headers.get()、body。
 * 不用內建 fetch，是因為它沒辦法指定連線時的 DNS 查詢（要另外裝 undici）；這裡用 safeLookup 檢查實際連線的 IP。
 */
function request(url, headers, signal, { method = 'GET', body = null } = {}) {
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(url, { method, headers: { ...headers, 'accept-encoding': 'gzip, deflate, br' }, lookup: safeLookup, signal }, (res) => {
      const enc = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
      const body = DECODERS[enc] ? res.pipe(DECODERS[enc]()) : res;
      if (body !== res) res.on('error', (e) => body.destroy(e));
      resolve({
        status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, url: url.href,
        headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v == null ? null : [].concat(v).join(', '); } },
        body: body instanceof Readable ? body : Readable.from(body),
        raw: res.headers,
        discard: () => res.resume(),
      });
    });
    req.on('error', (e) => reject(e.cause?.fatal ? e.cause : e));
    req.end(body ?? undefined);
  });
}

// 解壓縮後就不是原本的長度和編碼；連線相關的標頭也不交給瀏覽器
const DROP_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);

/**
 * 瀏覽器抓取用：代替瀏覽器發出一個請求（不跟轉址），一樣在連線時檢查 IP。
 * 回傳 Playwright route.fulfill 用的 { status, headers, body }。
 */
export async function fetchForBrowser(href, { method = 'GET', headers = {}, body = null } = {}) {
  const url = new URL(href);
  const res = await request(url, headers, AbortSignal.timeout(30000), { method, body });
  const out = {};
  for (const [k, v] of Object.entries(res.raw)) if (!DROP_HEADERS.has(k)) out[k] = [].concat(v).join(k === 'set-cookie' ? '\n' : ', ');
  return { status: res.status, headers: out, body: Buffer.from(await readLimited(res)) };
}

/**
 * 轉址過的網頁：在 HTML 裡加上 <base href="轉址後的網址">，頁面裡的相對連結、圖片、程式才會以轉址後的位置為準
 * （呼叫端拿到的只有 HTML，不知道最後的網址）。原本就有 <base> 的不動。
 * 直接在位元組上插入（只加英數字元），Big5 之類的編碼不會被改壞。
 */
export function addBaseHref(buf, url) {
  const text = Buffer.from(buf).toString('latin1');
  if (/<base\s[^>]*href/i.test(text.slice(0, 65536))) return Buffer.from(buf);
  const tag = Buffer.from(`<base href="${new URL(url).href.replace(/"/g, '%22')}">`, 'latin1');
  const head = text.slice(0, 65536).match(/<head[^>]*>/i);
  const at = head ? head.index + head[0].length : 0;
  return Buffer.concat([Buffer.from(buf).subarray(0, at), tag, Buffer.from(buf).subarray(at)]);
}

/** 自己處理轉址，每一跳都檢查位址 */
async function safeFetch(href, headers) {
  let url = new URL(href);
  for (let hop = 0; ; hop++) {
    await checkUrl(url);
    const res = await request(url, headers, AbortSignal.timeout(30000));
    const location = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!location) return res;
    res.discard(); // 轉址的內容不用讀，釋放連線
    if (hop >= MAX_REDIRECTS) throw new Error(`轉址太多次 ${href}`);
    url = new URL(location, url);
  }
}

async function readLimited(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Object.assign(new Error(`頁面太大（超過 10 MB）${res.url}`), { fatal: true });
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** 從 Content-Type 或 <meta charset> 判斷編碼（台灣網站常見 big5） */
function detectEncoding(buf, contentType) {
  const fromHeader = contentType?.match(/charset=["']?([\w-]+)/i)?.[1];
  if (fromHeader) return fromHeader;
  const head = new TextDecoder('latin1').decode(buf.slice(0, 4096));
  return head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
}

/** 全域速率限制：一般抓取和瀏覽器抓取共用，預設每秒 1 頁 */
export async function throttle(minInterval = 1000) {
  const wait = lastRequestAt + minInterval - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

/** 抓 HTML：全域速率限制（預設每秒 1 個請求）+ 重試；encoding 預設自動判斷 */
export async function fetchHtml(url, { minInterval = 1000, retries = 3, encoding = 'auto' } = {}) {
  for (let attempt = 1; ; attempt++) {
    await throttle(minInterval);
    try {
      const res = await safeFetch(url, { 'User-Agent': UA, 'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.5' });
      if (!res.ok) {
        // 403/429/503 常是驗證頁：看一下內容，是驗證就不重試
        if ([403, 429, 503].includes(res.status)) {
          const body = await readLimited(res).then((b) => new TextDecoder('utf-8').decode(b)).catch(() => '');
          if (isChallenge(body, res.status)) throw challengeError(url);
        }
        res.discard?.();
        throw new Error(`HTTP ${res.status} ${url}`);
      }
      let buf = await readLimited(res);
      // 被轉到別的網址：加上 <base>，解析連結時才會以轉址後的位置為準（res.url 是最後一跳的網址）
      if (res.url && res.url !== new URL(url).href) buf = addBaseHref(buf, res.url);
      const enc = encoding === 'auto' ? detectEncoding(buf, res.headers.get('content-type')) : encoding;
      let html;
      try {
        html = new TextDecoder(enc).decode(buf);
      } catch {
        html = new TextDecoder('utf-8').decode(buf);
      }
      // 有些網站驗證頁回 200：不擋下來會被當成「這頁沒有資料」，安靜地結束
      if (isChallenge(html, res.status)) throw challengeError(url);
      return html;
    } catch (err) {
      if (err.fatal || attempt >= retries) throw err;
      await sleep(3000 * attempt);
    }
  }
}
