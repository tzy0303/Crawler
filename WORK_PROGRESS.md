# 工作進度

**最近一次更新**：2026-12-25
**目前階段**：全專案檢查與改善（第一輪已推送；第二輪 = 獨立檢查後的修正，已在本機 commit，等複查通過才推）。下次接續請先看「下一步」。

## Git 基準

| 項目 | 內容 |
|---|---|
| Repository | `https://github.com/tzy0303/Crawler.git`（remote `origin`） |
| Branch | `main` |
| 開始時的 commit | `6ebb8a1`（工作目錄乾淨、和 `origin/main` 同步，沒有未提交的修改） |
| 遠端其他分支 | `data`、`data-beclass`：機器人每天強制覆蓋的資料分支，不要在上面做事 |
| 這次的 commit | 見 `git log 6ebb8a1..HEAD` |

## 已完成

1. Git 狀態檢查、Git 歷史機密掃描（沒有發現）。
2. 逐檔檢查全部程式（範圍見 [PROJECT_AUDIT.md](PROJECT_AUDIT.md)）。
3. 修正：SSRF 漏洞、暫存資料庫殘留、日誌清理失效、匯出路徑保護、資源釋放、幾個小型穩定性問題。
4. 效能：真實資料寫入 27 秒 → 約 1 秒（數據見 [OPTIMIZATION_LOG.md](OPTIMIZATION_LOG.md)）。
5. 整理：共用時間函式、backfill 去重複。
6. 文件：ARCHITECTURE、DEVELOPMENT、SECURITY、PROJECT_AUDIT、TODO、OPTIMIZATION_LOG、這個檔案；修正 README、PLAN。

## 第二輪（獨立檢查後）

- 前後端版的獨立檢查找到同名程式的問題，這裡一起修：瀏覽器抓取的轉址檢查、IPv6 隧道位址、抓不到資料卻顯示完成、104 壞日期／沒日期、日期學歷地區解析、CSV 公式注入、測試資料的地圖金鑰。詳見 [OPTIMIZATION_LOG.md](OPTIMIZATION_LOG.md) 第二輪、[PROJECT_AUDIT.md](PROJECT_AUDIT.md) 第六節。
- 新增 `test/redirect.test.js`（本機假伺服器測轉址）、`test/regressions.test.js`（每項一個修正前會失敗的測試）。
- 第一輪推送的 commit 是 `d6701f4`；第二輪只在本機 commit，**還沒推**。

## 修改的檔案

程式：`src/config.js`、`src/fragment.js`、`src/export.js`、`src/backfill.js`、`src/quality.js`、
`src/core/{fetcher,store,differ,merge,crawler,fsutil}.js`、`src/adapters/{mail104,accupass,ithelp}.js`、
`src/shared/query.js`、`src/shared/time.js`（新）、`public/app.js`、`public/index.html`、`test/core.test.js`

文件：`README.md`、`PLAN.md`，以及上面列的 7 份新文件。

## 測試結果

- `npm test`：第一輪後 50 個；第二輪後 **60 個全部通過**（開始時 44 個）。
- 端對端：在資料庫複本上跑完整流程（補欄位 → 加密匯出片段 → 合併 → 匯出網頁 → 品質檢查 → 解密並用 sql.js 查詢），全部正確。

## 未解決

- cheerio 相依套件的已知弱點：等上游新版（SECURITY.md R1）。
- 網頁的修改沒有在真的瀏覽器裡操作過。下次打開網站時，留意登入、篩選、排序、「網站管理」的勾選是否正常。
- **家裡電腦**：這個資料夾就是家裡電腦執行 BeClass 排程的地方，所以明天 06:00 的排程會直接用到新程式。第一次開資料庫時會自動建立新索引（6,000 多筆約 1 秒內）。

## 下一步（依優先順序）

1. 第二輪複查通過後推上 GitHub，到 Actions 看執行是否成功（推到 main 會自動觸發抓取和發佈）。若某個網站開始被標成「失敗」，可能就是這次新增的檢查抓到的問題（列表 0 筆或詳細頁全被擋），看錯誤訊息處理。
2. 隔天確認家裡電腦的 BeClass 同步成功（`data/logs/` 最新一個月的日誌）。
3. TODO.md 裡的 P4：升級 imapflow / mailparser / playwright-core；把測試拆成多個檔案。

## 中斷後怎麼接續

依序讀 `WORK_PROGRESS.md`（這個檔案）→ `TODO.md` → `OPTIMIZATION_LOG.md`，從 TODO 裡狀態是 ⬜ 的項目繼續。
已經是 ✅ 的項目都驗證過，不用重做。
