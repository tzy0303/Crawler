import { challengeError, isChallenge } from './challenge.js';
import { addBaseHref, checkUrl, fetchForBrowser, MAX_REDIRECT_HOPS, throttle, UA } from './fetcher.js';

/**
 * 用真的瀏覽器（Chrome，無畫面）抓網頁：給「內容要等 JavaScript 跑完才出現」的網站用。
 * sites.json 設 "browser": true 才會用；其他網站照舊用一般抓取（快、省資源）。
 *
 * - 用電腦上已安裝的 Chrome（GitHub Actions 的 ubuntu-latest 內建），不另外下載瀏覽器；
 *   要指定別的 Chrome/Edge 可設環境變數 CHROME_PATH
 * - User-Agent 在瀏覽器原本的字串後面加上 SiteUpdateWatcher/1.0，誠實標明是爬蟲
 * - 每個請求（含轉址、圖片以外的資源）都檢查不能連到內部網路
 * - 遇到 Cloudflare 之類的「確認你是人類」頁面就停，不繞過
 */

const MAX_CHARS = 10 * 1024 * 1024;
const SKIP_TYPES = new Set(['image', 'media', 'font']); // 用不到，省流量也比較快

let browserPromise = null;
let contextPromise = null;

async function getContext() {
  contextPromise ??= (async () => {
    const { chromium } = await import('playwright-core');
    browserPromise = chromium.launch(
      process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
    );
    const browser = await browserPromise;
    const probe = await browser.newPage();
    const defaultUa = await probe.evaluate(() => navigator.userAgent);
    await probe.close();
    const context = await browser.newContext({
      userAgent: `${defaultUa} ${UA}`,
      locale: 'zh-TW',
      serviceWorkers: 'block', // service worker 發的請求攔不到，直接停用
    });
    // 所有請求都由這裡代為連線（用 fetcher.js 的連線方式，連線時再檢查一次 DNS 查到的 IP），
    // 轉址也在這裡一跳一跳自己跟、每一跳先檢查位址。
    // 不能把 3xx 交還給瀏覽器：瀏覽器自己跟的轉址不會再經過這裡（Playwright 只攔第一個網址），
    // 外部網頁 302 到內網就會被放行。JavaScript 換頁是新的請求，會再進來這裡檢查。
    await context.route('**/*', async (route) => {
      const req = route.request();
      if (SKIP_TYPES.has(req.resourceType())) return route.abort();
      let response;
      let url = req.url();
      let redirected = false;
      try {
        // 帶上瀏覽器原本要送的標頭（含 cookie）；轉址後改用 GET、不帶內容（和瀏覽器一樣，307/308 除外）
        const all = Object.entries(await req.allHeaders()).filter(([k]) => !k.startsWith(':') && !['host', 'content-length'].includes(k));
        const origin = new URL(url).origin;
        let method = req.method(), body = req.postDataBuffer();
        for (let hop = 0; ; hop++) {
          await checkUrl(new URL(url));
          // 轉到別的網域時不帶原網站的 cookie 和登入資訊
          const headers = Object.fromEntries(new URL(url).origin === origin ? all : all.filter(([k]) => !['cookie', 'authorization'].includes(k)));
          response = await fetchForBrowser(url, { method, headers, body });
          const location = response.status >= 300 && response.status < 400 && response.headers.location;
          if (!location) break;
          if (hop >= MAX_REDIRECT_HOPS) throw new Error('轉址太多次');
          url = new URL(location, url).href;
          if (![307, 308].includes(response.status)) { method = 'GET'; body = null; }
          redirected = true;
        }
      } catch {
        return route.abort('blockedbyclient').catch(() => {});
      }
      // 網頁本身被轉到別的位置：交給瀏覽器的網址還是原本的，加上 <base> 讓相對連結和資源以新位置為準
      if (redirected && req.resourceType() === 'document' && /html/i.test(response.headers['content-type'] ?? '')) {
        response.body = addBaseHref(response.body, url);
      }
      await route.fulfill(response).catch(() => {});
    });
    await context.routeWebSocket(/.*/, (ws) => ws.close());
    return context;
  })();
  try {
    return await contextPromise;
  } catch (err) {
    contextPromise = null;
    throw Object.assign(new Error(`無法啟動瀏覽器（需要安裝 Chrome，或設定 CHROME_PATH）：${err.message}`), { fatal: true });
  }
}

/** 用瀏覽器開網頁，等內容載入完，回傳畫面上的 HTML（介面和 fetchHtml 相同，encoding 由瀏覽器處理） */
export async function fetchRendered(url, { minInterval = 1000, retries = 3, waitMs = 10000 } = {}) {
  await checkUrl(new URL(url));
  const context = await getContext();
  for (let attempt = 1; ; attempt++) {
    await throttle(minInterval);
    const page = await context.newPage();
    try {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // 等網路安靜下來（JavaScript 載完資料）；有些網站一直有追蹤請求，等不到就用目前的內容
      await page.waitForLoadState('networkidle', { timeout: waitMs }).catch(() => {});
      let html = await page.content();
      const status = res ? res.status() : 0;
      if (isChallenge(html, status)) {
        // 有些網站先顯示幾秒「檢查中」，網站自己判斷通過後會換成正常頁面：只等它，不點、不解驗證碼
        const challengeUrl = page.url();
        await page.waitForURL((u) => u.href !== challengeUrl, { timeout: 15000 }).catch(() => {});
        await page.waitForLoadState('networkidle', { timeout: waitMs }).catch(() => {});
        html = await page.content();
        if (isChallenge(html, status)) throw challengeError(url);
      }
      if (res && !res.ok()) throw new Error(`HTTP ${res.status()} ${url}`);
      if (html.length > MAX_CHARS) throw Object.assign(new Error(`頁面太大（超過 10 MB）${url}`), { fatal: true });
      return html;
    } catch (err) {
      if (err.fatal || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    } finally {
      await page.close().catch(() => {});
    }
  }
}

/** 抓完要關掉瀏覽器，否則程式不會結束 */
export async function closeBrowser() {
  if (!browserPromise) return;
  const browser = await browserPromise.catch(() => null);
  browserPromise = contextPromise = null;
  await browser?.close();
}
