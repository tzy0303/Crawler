import * as cheerio from 'cheerio';
import { addDerivedFields } from '../core/extract.js';
import { fetchHtml } from '../core/fetcher.js';
import { createGenericAdapter, urlSourceId } from './generic.js';

/**
 * ACCUPASS：首頁只放 18 個精選活動、沒有下一頁，新活動幾乎不會出現在那裡。
 * 改讀官方網站地圖（robots.txt 公開給爬蟲用的 sitemap，最新的在最前面）：
 *  1. 取最近 sinceDays 天新建的活動（活動編號開頭是建立日期 yyMMdd）
 *  2. 用瀏覽器開每個活動頁，讀活動資料（JSON-LD：日期、地點、主辦單位）
 *  3. 只留設定地區的活動（預設北部，和原本 area=north 相同）；沒寫地點的（線上活動）不收
 * 最近 sinceDays 天新建的活動每次都會重讀比對（有改算修改）；更早建立的不再重讀。
 */
export const SITEMAP = 'https://assets.accupass.com/sitemap/sitemap_event_1.xml';
export const NORTH = ['臺北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '宜蘭縣'];

/** 網站地圖 → [{ url, created: 'yyMMdd' }]（只要活動頁） */
export function parseSitemap(xml) {
  return [...xml.matchAll(/<loc>(?:<!\[CDATA\[)?\s*(https:\/\/www\.accupass\.com\/event\/(\d{6})\d*)\s*(?:\]\]>)?<\/loc>/g)]
    .map((m) => ({ url: m[1], created: m[2] }));
}

/** 台灣時間 n 天前的 yyMMdd */
export function sinceStamp(days, now = Date.now()) {
  return new Date(now - days * 86400_000).toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).slice(2, 10).replaceAll('-', '');
}

export function pageTitle(html) {
  const $ = cheerio.load(html);
  const t = $('meta[property="og:title"]').attr('content') || $('h1').first().text() || $('title').text();
  return t.replace(/\s*[|｜]\s*ACCUPASS.*$/i, '').trim() || null;
}

export function createAccupassAdapter(cfg) {
  const base = createGenericAdapter({ ...cfg, fetchDetail: true, browser: true });
  const regions = Array.isArray(cfg.regions) && cfg.regions.length ? cfg.regions : NORTH;
  return {
    ...base,
    browser: true,
    async collect({ fetch, log = () => {}, sinceDays = cfg.sinceDays ?? 3, now = Date.now(), fetchSitemap = () => fetchHtml(SITEMAP) }) {
      const since = sinceStamp(sinceDays, now);
      const all = parseSitemap(await fetchSitemap());
      const recent = [...new Map(all.filter((e) => e.created >= since).map((e) => [e.url, e])).values()];
      log(`[${cfg.id}] 網站地圖：共 ${all.length} 個活動，最近 ${sinceDays} 天新建 ${recent.length} 個，逐一讀取活動頁`);
      const items = [];
      let other = 0, failed = 0;
      for (const { url } of recent) {
        let html;
        try {
          html = await fetch(url, { waitMs: 3000 });
        } catch (err) {
          if (err.challenge || err.fatal) throw err; // 要求真人驗證：整個網站這次停下
          failed++;
          continue;
        }
        const { fields } = base.parseDetail(html, url);
        const name = pageTitle(html);
        const area = { ...fields };
        addDerivedFields(area, {});
        if (!name || !regions.includes(area['縣市'])) {
          other++;
          continue;
        }
        items.push({ name, url, sourceId: urlSourceId(url), fields });
      }
      log(`[${cfg.id}] 符合地區 ${items.length} 個、其他地區或線上 ${other} 個、讀取失敗 ${failed} 個`);
      return items;
    },
  };
}
