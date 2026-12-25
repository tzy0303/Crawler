# 專案盤點（2026-12-25）

## 一、概況

| 項目 | 內容 |
|---|---|
| 用途 | 每天抓活動網站和 104 職缺通知信，記錄每一筆的新增、修改時間，加密發佈成網頁 |
| 語言／執行環境 | JavaScript（ES 模組），Node.js ≥ 22.13；不用編譯、沒有 TypeScript |
| 資料庫 | SQLite（Node 內建 `node:sqlite`；瀏覽器端用 sql.js） |
| 套件 | cheerio（解析 HTML）、playwright-core（用 Chrome 抓）、imapflow + mailparser（讀信）、sql.js（網頁查詢） |
| 執行位置 | GitHub Actions（每日）、家裡電腦（BeClass）、GitHub Pages（網頁）、使用者的瀏覽器（解密與查詢） |
| 規模 | 程式約 3,500 行（`src/` 30 個檔案約 2,900 行、`public/app.js` 約 600 行）；測試 1 個檔案、50 個測試 |
| 資料量（本機） | BeClass 約 6,400 筆，資料庫約 38 MB；加密網頁資料約 10 MB |

架構與檔案用途見 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 二、檢查範圍

這次逐檔讀過下列全部檔案：

- `src/` 全部 30 個檔案（入口指令、`core/`、`adapters/`、`shared/`）
- `public/app.js`、`public/index.html`
- `.github/workflows/crawl.yml`、`scripts/*.ps1`
- `package.json`、`package-lock.json`（`npm audit`、`npm outdated`）、`.gitignore`、`.env.example`
- `config.json`、`sites.json`、`README.md`、`PLAN.md`
- `test/core.test.js`（只看結構和相關測試；fixtures 沒有逐一看）
- Git 歷史（掃描權杖格式）

## 三、整體評價

專案原本就有不錯的基礎：模組分工清楚（adapter / core / shared）、註解用中文寫「為什麼」、安全設計完整（加密、SSRF 防護、CSP、workflow 權限分離、不繞過真人驗證）、有一套覆蓋核心判斷邏輯的測試，雲端每次執行前都會先跑測試。

這次找到的問題集中在：一個真的資安漏洞（S1）、幾個「失敗時才會出現」的資源清理問題、一個從來沒有生效的功能（日誌清理）、資料量變大後會變慢的查詢，以及維護文件不足。

## 四、發現的問題

等級：P0 嚴重資安或穩定性、P1 重要、P2 效能與架構、P3 可讀性與文件、P4 非必要。

| # | 等級 | 問題 | 位置 | 狀態 |
|---|---|---|---|---|
| 1 | P0 | SSRF 檢查沒擋到 IPv6 裡藏著的內部 IPv4（`[::ffff:127.0.0.1]` 等） | `src/core/fetcher.js` | 已修正 |
| 2 | P1 | 解密後的暫存資料庫在失敗時留在系統暫存資料夾 | `src/fragment.js` | 已修正 |
| 3 | P1 | 日誌清理的正規表示式少了反斜線，「保留 12 個月」從來沒有作用 | `src/config.js` | 已修正 |
| 4 | P1 | 匯出時打錯輸出路徑會刪掉整個專案 | `src/export.js` | 已修正 |
| 5 | P2 | 用標題找同一筆時沒有索引，每新增一筆都掃過整個網站（資料越多越慢） | `src/core/differ.js`、`store.js` | 已修正 |
| 6 | P2 | 每存一筆都用 `toLocaleString` 算台灣時間，很慢 | `src/core/store.js` 等 6 處 | 已修正 |
| 7 | P2 | 合併失敗時來源資料庫沒關 | `src/core/merge.js` | 已修正 |
| 8 | P2 | 網頁查詢出錯時 sql.js statement 沒釋放（WebAssembly 記憶體） | `public/app.js` | 已修正 |
| 9 | P2 | 104 第一次讀 90 天的信，全部信件 HTML 一起留在記憶體 | `src/adapters/mail104.js` | 已修正 |
| 10 | P2 | 依欄位排序時欄位名稱拼進 SQL（實際無法注入，但不易確認） | `src/shared/query.js` | 已修正 |
| 11 | P3 | 台灣時間的寫法重複 6 次；`config.js` 為了時間函式而依賴資料庫模組 | 多處 | 已修正（`src/shared/time.js`） |
| 12 | P3 | `backfill.js` 有 4 個內容一樣的一次性修正、一段註解放錯位置 | `src/backfill.js` | 已修正 |
| 13 | P3 | 「每天自動抓」勾選存失敗時沒有任何提示 | `public/app.js` | 已修正 |
| 14 | P3 | README 說 104 第一次讀 30 天的信，實際是 90 天；PLAN.md 描述的是已經拿掉的架構 | `README.md`、`PLAN.md` | 已修正 |
| 15 | P3 | 沒有架構、開發、資安文件 | — | 已新增 |
| 16 | P2 | cheerio 的相依套件有已知弱點，目前沒有可用的修正版 | `package.json` | 接受風險，見 SECURITY.md R1 |
| 17 | P3 | DNS rebinding（檢查和連線各查一次 DNS） | `src/core/fetcher.js` | 接受風險，見 SECURITY.md R2 |
| 18 | P4 | imapflow、mailparser、playwright-core 有較新的小版本 | `package.json` | 未處理，見 TODO.md |
| 19 | P4 | IT 邦幫忙文章連結格式錯誤時 `new URL` 會丟錯，整個網站這次失敗 | `src/adapters/ithelp.js` | 已修正 |
| 21 | P4 | 抓取失敗後的收尾若也失敗，會蓋掉原本的錯誤訊息 | `src/core/crawler.js` | 已修正 |
| 20 | P4 | 測試全部在一個約 850 行的檔案裡 | `test/core.test.js` | 未處理，見 TODO.md |

## 五、技術債與後續方向

- **測試檔案太大**：可以依模組拆成 `test/adapters.test.js`、`test/differ.test.js`…，`npm test` 的設定已經會跑 `test/**/*.test.js`，拆開不用改設定。
- **store.js 和 differ.js 互相 import**：目前可以正常運作（見 ARCHITECTURE.md 最後一節）；若要拆，可以把 `matchKey` 移到 `extract.js`。
- **網頁 `app.js` 600 行在一個檔案**：功能區塊（登入、查詢、篩選紀錄、網站管理）已經有分段註解；要拆成多個模組需要改成 `type="module"` 並調整 CSP，暫時不值得。
- **沒有 lint／格式工具**：專案小、風格一致，目前靠人工維持。要加的話建議只加 `node --check`（語法檢查）到 workflow，不引入新套件。

## 六、第二輪：獨立檢查後發現的問題（2026-12-25）

另一個工作階段獨立複查前後端版時，發現同名程式的問題，這裡一起修。每一項都有「修正前的程式會失敗」的測試（在修正前的版本上實際跑過，全部失敗）。

| # | 等級 | 問題 | 位置 | 狀態 |
|---|---|---|---|---|
| 22 | P0 | 瀏覽器抓取時轉址不會再檢查位址，外部網頁 302 到內網就讀得到（SECURITY.md S6） | `src/core/browser.js` | 已修正 |
| 23 | P1 | 6to4、Teredo、IPv4 轉換位址裡藏的內網 IPv4 沒擋（S7） | `src/core/fetcher.js` | 已修正 |
| 24 | P1 | 抓不到資料也顯示完成：第 1 頁列表 0 筆、詳細頁全部被擋都標成 done，不會通知 | `src/core/crawler.js` | 已修正 |
| 25 | P1 | 104 信件 Date 壞掉時 mailparser 默默填「現在」，同一封信每次讀都變成新的一天 | `src/adapters/mail104.js` | 已修正：改用 IMAP 收信時間，都沒有就不寫日期 |
| 26 | P1 | 沒有日期的 104 通知會洗掉已記下的通知日期和次數 | `src/core/differ.js` | 已修正：沒日期就不動已有的這筆 |
| 27 | P3 | 日期解析：電話 0800-12-3456、IP 192.168.1.1 被當成日期，13 月照收；JSON-LD 的 UTC 時間沒換成台灣日期 | `src/adapters/generic.js` | 已修正 |
| 28 | P3 | 學校名稱（國立陽明交通大學）被當成學歷；「新竹市科學園區」被當成地區、「臺北市 中正區」只認到縣市 | `mail104.js`、`src/core/extract.js` | 已修正 |
| 29 | P3 | 下載 CSV 的公式注入（S8） | `public/app.js` | 已修正 |
| 30 | P3 | 測試資料裡有 BeClass 公開的地圖金鑰，SECURITY.md 卻寫沒有（S5 更正） | `test/fixtures/beclass-detail.html` | 已遮掉，沒改寫歷史 |
| 31 | P3 | DNS rebinding 複查：仍無法在不換連線方式的情況下固定 IP | — | 接受風險，SECURITY.md R2 已更新原因 |
