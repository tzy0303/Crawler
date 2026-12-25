# 待辦清單

等級：P0 嚴重資安或穩定性、P1 重要、P2 效能與架構、P3 可讀性與文件、P4 非必要。
狀態：✅ 完成並驗證、⏸ 接受風險、⬜ 未處理。詳細說明見 [PROJECT_AUDIT.md](PROJECT_AUDIT.md)。

| 等級 | 問題 | 處理方式 | 狀態 | 驗證 |
|---|---|---|---|---|
| P0 | SSRF：IPv6 裡藏著的內部 IPv4 沒擋到 | 展開 IPv6 後檢查嵌入的 IPv4 | ✅ | 新測試；修正前確認被放行，修正後擋下 |
| P1 | 解密後的暫存資料庫失敗時沒刪 | `try/finally` | ✅ | 錯誤密碼合併後暫存資料夾沒有殘留 |
| P1 | 日誌從來沒被清理 | 修正正規表示式，`pruneLogs` 可測試 | ✅ | 新測試 |
| P1 | 匯出打錯路徑會刪掉專案 | `fsutil.unsafeOutputDir` | ✅ | 新測試（只在暫存資料夾） |
| P2 | 用標題找同一筆沒有索引 | 運算式索引 `idx_events_match_title` | ✅ | 查詢計畫確認使用索引；真實資料 27 秒 → 約 1 秒 |
| P2 | 台灣時間計算慢 | `src/shared/time.js` 固定 +8 小時 | ✅ | 20 萬個隨機時間點和舊寫法結果相同 |
| P2 | upsert 每次重新準備 SQL | `store.stmt` 快取 | ✅ | 效能測試 |
| P2 | 合併失敗時來源資料庫沒關 | `try/finally` | ✅ | 全部測試通過 |
| P2 | 網頁 sql.js statement 出錯時沒釋放 | `try/finally` | ✅ | 用 sql.js 在 Node 模擬查詢 |
| P2 | 104 信件 HTML 全部留在記憶體 | 讀到就解析，只留職缺 | ✅ | .eml 測試通過（沒有真實信件可以量記憶體） |
| P2 | 排序欄位名稱拼進 SQL | 改參數 | ✅ | 新測試 + sql.js |
| P2 | cheerio 相依套件弱點 | 等 cheerio 新版 | ⏸ | 見 SECURITY.md R1 |
| P3 | DNS rebinding | 需要時改用自訂 dispatcher | ⏸ | 見 SECURITY.md R2 |
| P3 | 時間寫法重複、config 依賴資料庫模組 | `src/shared/time.js` | ✅ | 全部測試通過 |
| P3 | backfill 重複的修正 | `resetSite()` | ✅ | 在資料庫複本上執行成功 |
| P3 | 勾選存失敗沒提示 | 顯示錯誤、還原勾勾 | ✅ | 語法檢查（沒有在瀏覽器實際操作） |
| P3 | README／PLAN 和程式不一致 | 修正 | ✅ | 人工核對 |
| P3 | 缺少架構、開發、資安文件 | ARCHITECTURE / DEVELOPMENT / SECURITY | ✅ | 文件裡的指令除了 `npx http-server` 以外都實際執行過 |
| P4 | imapflow 2.10→2.15、mailparser 3.14→3.15、playwright-core 1.65→1.66 | `npm update`，再跑 `npm test`；IMAP 要實際讀一次信確認 | ⬜ | — |
| P4 | ithelp 連結格式錯誤會讓整個網站失敗 | `articleLinks` 裡的 `new URL` 包 try，壞連結略過 | ✅ | 手動用壞連結測試，其他文章照常處理 |
| P4 | 轉址到別的路徑後，相對連結以原網址解析（第二輪） | 轉址過的網頁加上 `<base href>`，解析連結以它為準 | ✅ | 本機假伺服器 302 到別的路徑；修正前瀏覽器載不到相對路徑的程式 |
| P4 | 測試檔案太大 | 依模組拆檔 | ⬜ | — |
| P4 | `crawler.js` 失敗時的 `recomputeSiteFields` 若也失敗會蓋掉原本的錯誤 | 收尾包 try，只記錄，往外丟原本的錯誤 | ✅ | 全部測試通過 |
| P0 | 瀏覽器抓取時轉址沒再檢查位址（第二輪） | 程式自己跟轉址，每一跳檢查 | ✅ | 本機假伺服器 302 和 JavaScript 跳轉測試；修正前讀到內網內容 |
| P1 | 6to4、Teredo、IPv4 轉換位址沒擋（第二輪） | 展開後看裡面的 IPv4；Teredo 一律不連 | ✅ | 新測試 |
| P1 | 抓不到資料也顯示完成（第二輪） | 第 1 頁 0 筆、一頁 3 筆以上詳細頁全失敗、整次沒拿到資料 → 標成失敗 | ✅ | 新測試 |
| P1 | 104 壞日期變成「現在」、沒日期會洗掉通知紀錄（第二輪） | 用 IMAP 收信時間；沒日期不動已有資料 | ✅ | 新測試 |
| P3 | 日期、學歷、地區解析錯誤；CSV 公式注入；測試資料的地圖金鑰（第二輪） | 見 PROJECT_AUDIT.md 第六節 | ✅ | 新測試（修正前的版本全部失敗） |
| P3 | DNS rebinding | 要固定 IP 得安裝 undici 換連線方式；瀏覽器抓取做不到 | ⏸ | 見 SECURITY.md R2 |
