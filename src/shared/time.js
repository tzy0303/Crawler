// 時間格式：Node 和瀏覽器共用（瀏覽器端由 src/export.js 複製到網頁的 shared/）。
// 全專案的時間都存成台灣時間字串 "YYYY-MM-DD HH:mm:ss"：可以直接用字串比較大小、排序。

const TAIPEI_OFFSET_MS = 8 * 3600_000; // 台灣固定 UTC+8（1980 年以後沒有日光節約時間）

/**
 * 某個時間點（預設現在，毫秒）的台灣時間 "YYYY-MM-DD HH:mm:ss"。
 * 結果和 toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }) 相同，但快很多
 * （toLocaleString 每次都要建立時區格式器，每存一筆資料都會呼叫）。
 */
export const taipeiTime = (ms = Date.now()) => new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');

/** 台灣日期 "YYYY-MM-DD"；daysAgo = 幾天前 */
export const taipeiDate = (daysAgo = 0, nowMs = Date.now()) => taipeiTime(nowMs - daysAgo * 86400_000).slice(0, 10);
