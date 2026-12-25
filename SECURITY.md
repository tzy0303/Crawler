# 安全說明

這個專案的程式放在 **public repo**，網頁放在公開的 GitHub Pages。所以安全設計的前提是：**任何人都看得到程式和加密後的資料檔**，資料的保密只靠網站密碼。

最近一次全面檢查：2026-12-25。

## 一、保護什麼、怎麼保護

| 要保護的 | 方式 | 程式位置 |
|---|---|---|
| 爬到的資料（活動、104 職缺） | AES-256-GCM 加密；金鑰由網站密碼經 PBKDF2-SHA256（60 萬次）推導。`data` 分支、`data-beclass` 分支、網頁的 `data.enc` 都只放加密檔 | `src/shared/crypto.js` |
| 網站密碼太弱 | 至少 12 個字，否則匯出、加密直接失敗 | `assertStrongPassword` |
| 忘了設密碼就把資料公開 | 雲端沒有 `SITE_PASSWORD` 時整個流程停止 | `crawl.yml`「取回資料庫」、`export.js`、`beclass-sync.js` |
| 瀏覽器記住登入 | 只存「不能匯出」的 WebCrypto 金鑰（IndexedDB），不存密碼；30 天失效 | `public/app.js` 的 `saveKey` |
| 網頁用的 GitHub 權杖 | 用網站金鑰加密後才存在瀏覽器；沒有網站密碼時只放記憶體 | `public/app.js` 的 `storeGhToken` |
| 104 信箱密碼 | 只在 GitHub Secrets / 本機 `.env`；只給「抓取」步驟 | `crawl.yml` |
| 爬蟲被當成攻擊內網的跳板（SSRF） | 每個網址、每次轉址都檢查不是內部網路位址；瀏覽器抓取時每個請求也檢查 | `src/core/fetcher.js` 的 `isPrivateAddress`、`src/core/browser.js` |
| 網頁被注入程式（XSS） | 所有資料都用 `esc()` 轉義；外部連結只允許 http/https；嚴格 CSP（只執行本站程式）；sql.js 放在本站，不用外部 CDN | `public/app.js`、`public/index.html` |
| 被嵌進別的網站（點擊劫持） | 在框架裡開啟時不顯示 | `public/app.js` 第 3 行 |
| SQL 注入 | 一律用 `?` 參數；網頁的欄位篩選只接受資料庫裡真的有的欄位（白名單） | `src/shared/query.js` |
| 雲端日誌公開 | GitHub Actions 的紀錄任何人都看得到：雲端只印數量，不印活動或職缺名稱 | `src/core/crawler.js` 的 `ON_CI` |
| 套件被植入惡意程式 | `npm ci --ignore-scripts`（不執行安裝腳本）；這一步拿不到任何密碼；GitHub Actions 用固定的 commit SHA | `crawl.yml` |
| workflow 權限 | 預設沒有權限；抓取、發佈網頁、開 Issue 分成三個 job，各自只拿需要的權限；checkout 不保留權杖 | `crawl.yml` |
| 家裡電腦被遠端控制 | 家裡電腦執行的是本機資料夾的程式，GitHub 無法叫它執行任何東西；推資料用的權杖只放在 HTTP 標頭 | `src/beclass-sync.js`、`src/core/github.js` |
| 網站要求真人驗證 | 偵測到就停下來、通知人，不解驗證碼、不換 IP、不偽裝瀏覽器；User-Agent 誠實標明是爬蟲 | `src/core/challenge.js` |

## 二、2026-12-25 檢查結果

| # | 等級 | 問題 | 影響 | 處理 | 驗證 |
|---|---|---|---|---|---|
| S1 | **高** | SSRF 檢查沒擋到 IPv6 裡藏著 IPv4 的位址。Node 會把網址 `[::ffff:127.0.0.1]` 改寫成 `[::ffff:7f00:1]`，原本只認點分格式，所以這類位址全部放行；NAT64（`64:ff9b::`）、舊式 site-local（`fec0::`）也沒擋 | 活動網址來自爬到的列表頁，惡意網站可以放這種連結，讓雲端的爬蟲連到雲端主機資訊服務（169.254.169.254）或本機服務 | 把 IPv6 完整展開後檢查裡面嵌入的 IPv4；看不懂的位址一律不連 | 測試「SSRF：IPv6 裡藏著內部 IPv4…」；修正前實際確認 4 種網址會被放行，修正後全部擋下，公開位址照常放行 |
| S2 | 中 | `fragment.js` 合併或匯出失敗時，**解密後**的資料庫暫存檔會留在系統暫存資料夾 | 家裡電腦或雲端主機的暫存資料夾裡留下未加密的資料 | 用 `try/finally` 一定刪掉暫存檔（含 `-wal`、`-shm`） | 用錯誤密碼合併，確認暫存資料夾沒有留下檔案 |
| S3 | 低 | 依網站欄位排序時，欄位名稱（來自爬到的網頁）直接拼進 SQL 字串。原本有去掉引號，實際上無法注入，但很難一眼確認安全 | 以後有人改這段時容易改出漏洞 | 改成用參數傳入 | 測試「依網站欄位排序…名稱帶引號也正常」；也用 sql.js 驗證瀏覽器端 |
| S4 | 低 | `export.js` 會整個刪掉輸出資料夾，打錯路徑（例如 `.`）會刪掉整個專案 | 資料遺失（不是攻擊，是操作失誤） | 輸出資料夾包含專案、或裝著別的東西時拒絕 | 測試「匯出資料夾保護」（只在暫存資料夾測試） |
| S5 | 低 | Git 歷史、目前追蹤的檔案沒有密碼或權杖；`.env` 沒有被追蹤。**更正（第二輪）**：測試資料 `test/fixtures/beclass-detail.html` 有一段 `AIza` 開頭的 Google 地圖金鑰，是 BeClass 網頁本來就公開給瀏覽器的嵌入地圖金鑰 | 不是這個專案的機密，但掃描工具會一直報 | 測試資料裡遮掉；照指示**不改寫 Git 歷史** | 測試「測試資料裡沒有金鑰字串」 |
| S6 | **中高** | 用瀏覽器抓（ACCUPASS 等）時，轉址不會再檢查位址：Playwright 只攔第一個網址，交還給瀏覽器的 302 由瀏覽器自己跟，外部網頁 302 到內網就讀得到內網內容；JavaScript 跳到會轉址的頁也一樣 | 被抓的網站可以讓爬蟲讀內網或主機資訊服務 | 轉址改由程式自己一跳一跳跟，每一跳先檢查位址，3xx 不交還給瀏覽器 | 測試「瀏覽器抓取：HTTP 302 和 JavaScript 跳轉…」用兩台本機假伺服器；修正前實測讀到內網內容，修正後擋下，正常轉址照常可以跟 |
| S7 | 中 | IPv6 的 6to4（`2002::/16`）、Teredo（`2001:0::/32`）、IPv4 轉換位址（`::ffff:0:a.b.c.d`）裡藏的內網 IPv4 沒擋 | 同 S1 | 6to4、IPv4 轉換位址看裡面的 IPv4；Teredo 一律不連 | 測試「IPv6 的 6to4、Teredo…」；修正前 4 個位址放行，修正後擋下 |
| S8 | 低 | 下載 CSV 沒處理 `=`、`+`、`-`、`@` 開頭的內容，用 Excel 開時可能被當成公式（CSV 注入；內容來自被抓的網站） | 開檔的人可能被誘導點到惡意連結 | 這類內容前面加 `'` | 測試「下載 CSV…」 |

## 三、已知但目前接受的風險

| # | 風險 | 為什麼先接受 | 什麼時候要處理 |
|---|---|---|---|
| R1 | `npm audit`：cheerio 用的 `domutils` 3.x、`css-what` 6.x 有已知弱點（極深或極寬的 HTML 會讓解析很慢或堆疊溢位） | cheerio 1.2.0 已經是最新版，它自己指定 domutils 3.x，目前沒有相容的修正版本；`npm audit fix --force` 會把 cheerio 降到 0.22，不能用。影響只是「某個網站的某次抓取失敗或變慢」，不會洩漏資料 | cheerio 出新版時執行 `npm update cheerio`，再跑 `npm test` 和 `npm audit --omit=dev` |
| R2 | DNS rebinding（瀏覽器抓取）：檢查網址時查一次 DNS，Chrome 連線時自己再查一次，兩次結果可能不同 | 一般抓取已經處理：改用 node:http/https 的 `lookup`，在真正連線時檢查查到的 IP（`fetcher.js` 的 `safeLookup`，有測試）。瀏覽器抓取的 DNS 是 Chrome 自己查的，程式拿不到連線用的 IP，只能在每個請求送出前檢查網址（含每一次轉址）。要抓的網站都是自己選的，攻擊者要能控制那個網站的 DNS 才做得到 | 如果開放別人新增網站，或改在有敏感內網的電腦上抓：瀏覽器抓取改成所有請求都由程式代抓（`route.fulfill`），或停用瀏覽器抓取 |
| R3 | GitHub Pages 同網域：同一個 GitHub 帳號的其他 Pages 網站可以讀到這裡瀏覽器裡存的東西 | README 已經提醒「不要在同一帳號開別的 Pages 網站」 | 要開別的 Pages 網站前，先幫這個專案設定自訂網域 |
| R4 | 網站密碼是共用密碼，不是個人帳號；沒有登入次數限制 | 靜態網站做不到伺服器端限制；靠密碼長度（≥ 12）和 PBKDF2 60 萬次讓離線猜測很慢 | 密碼外流時：改 GitHub Secret `SITE_PASSWORD` 和家裡電腦 `.env`，下次發佈就會用新密碼 |

## 四、操作時的安全注意

- **新增網站前看 robots.txt**；網站要求真人驗證時停用它，不要想辦法繞過。
- 權杖一律用 **fine-grained token**、只授權這個 repo、設到期日；網頁用和家裡電腦用的分開。
- 不要把 `.env`、`data/`、`mail/*.eml` 加進 git（`.gitignore` 已排除）。
- 換網站密碼：GitHub Secrets 的 `SITE_PASSWORD` 和家裡電腦 `.env` 要一起改，兩邊不同會讓 BeClass 合併失敗。
- 懷疑權杖外流：到 GitHub → Settings → Developer settings → Fine-grained tokens 直接撤銷，再建新的。

## 五、怎麼自己再檢查一次

```bash
npm audit --omit=dev                     # 套件已知弱點
npm test                                 # 包含 SSRF、密碼長度、加解密的測試
git log -p --all | grep -nE "ghp_|github_pat_|AKIA|IMAP_PASSWORD=[^x ]"   # Git 歷史裡有沒有權杖（應該沒有輸出）
git ls-files | grep -iE "\.env$|\.pem$|\.key$"                            # 有沒有追蹤到機密檔（應該沒有輸出）
```
