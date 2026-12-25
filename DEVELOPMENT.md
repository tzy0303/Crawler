# 開發與維護手冊

這份文件寫給「自己動手改這個專案」的人：不靠 AI，照步驟就能修改、測試、除錯、回復。
架構與每個檔案的用途看 [ARCHITECTURE.md](ARCHITECTURE.md)；日常使用與 GitHub 設定看 [README.md](README.md)。

## 1. 環境

- Node.js **22.13 以上**（用到內建的 `node:sqlite` 和 `--env-file-if-exists`）。雲端用 Node 24，本機目前是 Node 25。
- 不需要另外裝資料庫。
- 要抓 `browser: true` 的網站（BeClass、ACCUPASS）需要電腦上有 Google Chrome，或用環境變數 `CHROME_PATH` 指定 Chrome/Edge 的位置。

```bash
npm install          # 第一次，或 package.json 改過之後
npm test             # 跑測試（約 40 秒）
```

## 2. 本機執行

```bash
npm run crawl                              # 抓所有啟用的網站（增量），存到 data/crawler.db
npm run crawl -- --site ithelp             # 只抓一個網站
npm run crawl -- --site beclass --pages 3  # 最多抓 3 頁
npm run crawl -- --site beclass --full     # 全部頁面（BeClass 要 1～2 小時）
npm run crawl -- --skip beclass            # 跳過某些網站（逗號分隔）

node src/backfill.js                       # 補衍生欄位、跑一次性修正
node src/quality.js                        # 資料品質檢查，沒問題就什麼都不印
node src/export.js _site                   # 產生網頁到 _site/（.env 有 SITE_PASSWORD 就加密）
```

`npm run crawl` 會自動讀 `.env`；直接用 `node src/...` 執行時要自己加 `--env-file-if-exists=.env`。
要換資料庫位置：設環境變數 `DB_FILE`，例如 `DB_FILE=data/test.db npm run crawl -- --site ithelp`。

**看產生的網頁**：網頁用到 ES 模組，不能直接雙擊 `_site/index.html` 開檔，要用任何一個靜態檔案伺服器開，例如 `npx http-server _site`，再用瀏覽器開它印出的網址。

## 3. 設定在哪裡改

| 想改的東西 | 改哪裡 |
|---|---|
| 內建網站要不要抓、抓幾頁 | `config.json` 的 `sites.<id>` |
| 網頁上新增的網站 | 網頁的「網站管理」，或直接改 `sites.json` |
| 網頁只放幾天內的資料 | `config.json` 的 `webRetentionDays` |
| 雲端每天幾點抓 | `.github/workflows/crawl.yml` 的 `cron`（UTC 時間，台灣減 8 小時） |
| 家裡電腦每天幾點抓 BeClass | `scripts/install-beclass-task.ps1` 的 `-At '06:00'`，改完重新執行這個腳本 |
| 密碼、權杖 | 本機 `.env`；雲端 GitHub → Settings → Secrets |
| 每天會變、不算修改的欄位 | adapter 的 `volatileFields`（自訂網站在 `sites.json`） |
| 哪些欄位出現在表格上 | `public/app.js` 的 `FIRST`、`HIDE`、`SHOW_COLS` |

## 4. 常見修改

### 4.1 網站改版，某個欄位抓不到了

1. 用瀏覽器打開那個網站，按 F12 看 HTML，找到欄位現在的位置。
2. 打開那個網站的 adapter（`src/adapters/<網站>.js`），改 `parseList` 或 `parseDetail` 裡的 CSS 選擇器或正規表示式。
3. 把新的頁面存成測試資料：瀏覽器「另存網頁（只要 HTML）」→ 放到 `test/fixtures/`。
4. 在 `test/adapters.test.js` 加一個測試：讀 fixture → 呼叫 `parseList` / `parseDetail` → 檢查欄位。可以照著現有的 `beclass parseList：2026-11 改版後的列表` 寫。
5. `npm test` 通過後再推上去。

### 4.2 新增一個網站

先試**不用寫程式**的方法：網頁「網站管理」→ 新增 → 填列表頁網址。可以用的話就完成了。

不行（例如網站結構特殊）才寫專用 adapter：

1. 複製一個最接近的 adapter 當起點：翻頁型參考 `beclass.js`，一次取得全部的參考 `ithelp.js`。
2. 介面見 [ARCHITECTURE.md](ARCHITECTURE.md)「網站轉接器」。至少要有 `id`、`name`、`baseUrl`，以及 `listUrl` + `parseList`（或 `collect`）。
3. 在 `src/adapters/index.js` 的 `builtinAdapters` 註冊。
4. 在 `config.json` 的 `sites` 加 `"<id>": { "enabled": true, "maxPages": 5, "initialPages": 5 }`。
5. 本機試抓：`DB_FILE=data/test.db npm run crawl -- --site <id> --pages 1`，看 `data/logs/` 的日誌。
6. 加測試，`npm test`。

**新增前先看網站的 robots.txt**，禁止抓的就不要加。遇到「請確認你是真人」頁面時，程式會停下來，不要嘗試繞過。

### 4.3 加一個網頁上的查詢功能

查詢都在 `src/shared/query.js`（Node 和瀏覽器共用）。網頁透過 `public/app.js` 的 `staticApi` 呼叫：

1. 在 `query.js` 寫一個函式，參數是 `db`（只用 `db.prepare(sql).get(...)` / `.all(...)`）。
2. **使用者輸入一律用 `?` 參數傳入**，不要拼進 SQL 字串。
3. 在 `app.js` 的 `staticApi` 加一個路徑對應到這個函式。
4. 改了 `app.js` 要把 `public/index.html` 裡的 `app.js?v=` 換一個新的版本號（例如今天日期），瀏覽器才不會用舊的。

### 4.4 修改資料庫結構

- **加欄位**：在 `store.js` 的 `migrateEvents` 裡檢查欄位存不存在，不存在才 `ALTER TABLE ... ADD COLUMN`（照 `migrateMatchKey` 的寫法）。不要只改 `EVENTS_COLUMNS`，舊資料庫不會自動多出欄位。
- **改既有資料**（欄位改名、清掉錯誤資料）：在 `src/backfill.js` 的 `MIGRATIONS` **最後面**加一項，id 用「日期-說明」。每個 id 只會執行一次。**不要改或刪已經有的 id**。
- **網站的欄位**（地點、類別…）存在 `fields_json`，加新欄位不用改資料表。

### 4.5 改「同一筆／修改」的判斷

在 `src/core/differ.js`。這是最容易造成「全部資料都被當成修改」的地方，改之前：

1. 先在對應的 `test/*.test.js` 寫測試描述你要的行為。
2. 改完跑 `npm test`，特別注意 `用名稱判斷`、`網站重開換 ID`、`只是多了欄位` 這幾個測試。
3. 如果改了 `matchKey` 的規則，要把 `store.js` 的 `MATCH_KEY_VERSION` 加 1，開資料庫時才會全部重算。
4. 如果改了 `findExisting` 裡的 `json_extract(match_key, '$[1]')`，`store.js` 的 `idx_events_match_title` 索引也要改成一樣的寫法，不然會變得很慢。

## 5. 測試

```bash
npm test                                                          # 全部
node --test --test-name-pattern="104" test/mail104.test.js        # 只跑一個檔裡名稱含「104」的測試
```

- 測試依模組分檔（`test/*.test.js`，各檔用途見 ARCHITECTURE.md），網站的 HTML 範例在 `test/fixtures/`。
- 測試不連外部網路：抓網頁的地方都傳入假的 `fetch`；轉址和 DNS 的測試用本機假伺服器（`test/redirect.test.js`）。
- 雲端每次抓取前都會先跑測試，**測試失敗就不抓、不發佈**。所以推上去前一定要先在本機跑。

## 6. 除錯

| 症狀 | 先看哪裡 |
|---|---|
| 雲端抓取失敗 | GitHub → Actions → 那次執行 → 展開失敗的步驟；或 repo 的「每日抓取有問題」Issue |
| BeClass 很多天沒更新 | 家裡電腦的 `data/logs/YYYY-MM.log`；工作排程器裡「網站更新爬蟲 BeClass 同步」的上次執行結果 |
| 某網站「要求真人驗證」 | 網站不想被自動抓。減少頁數、改用官方 RSS／通知信，或在設定裡停用 |
| 某欄位填寫率大幅下降 | 網站改版，見 4.1 |
| 網頁打不開／很慢 | 瀏覽器 F12 → Console；資料太大就把 `webRetentionDays` 調小 |
| 104 信箱登入失敗 | `IMAP_USER` 要是完整信箱，`IMAP_PASSWORD` 要是 Gmail 的「應用程式密碼」 |

雲端的執行紀錄是**公開的**，所以雲端不會印出活動或職缺名稱，只印數量。要看細節請在本機跑。

在本機查資料庫：

```bash
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('data/crawler.db',{readOnly:true});console.table(d.prepare('SELECT site_id,status,started_at,new_count,updated_count,error FROM crawl_runs ORDER BY id DESC LIMIT 10').all())"
```

或用 [DB Browser for SQLite](https://sqlitebrowser.org/) 直接打開 `.db` 檔。

## 7. 部署

- **雲端**：推到 `main` 就會自動執行（`sites.json`、`config.json`、`src/`、`public/`、workflow 有變動時）。也可以在 GitHub → Actions → 每日抓取 → Run workflow 手動執行。
- **家裡電腦**：執行的是本機資料夾裡的程式，**不會自動更新**。程式改了要在家裡電腦 `git pull`。第一次安裝見 README「BeClass（家裡電腦）」。

## 8. 回復

| 要回復的東西 | 怎麼做 |
|---|---|
| 程式改壞了（還沒推） | `git diff` 看改了什麼；`git checkout -- <檔案>` 丟掉某個檔案的修改 |
| 程式改壞了（已經推了） | `git revert <commit>` 產生一個反向的 commit 再推，不要用 `push --force` |
| 資料庫被寫壞 | GitHub → Actions → 找資料正常那天的執行 → Artifacts 下載 `crawler-db-…`；或家裡電腦 `data/backups/` 的備份。還原步驟見 README「備份與還原」 |
| 解密備份檔 | `node --env-file-if-exists=.env src/secure.js decrypt <備份檔> data/crawler.db` |

## 9. 程式風格

- ES 模組（`import`），不用編譯，不用 TypeScript。註解用中文，寫「為什麼」而不是「做什麼」。
- 錯誤：同一頁重試也沒用的錯誤加 `fatal: true`；要整個網站停下來的加 `challenge: true`（見 `core/challenge.js`）。
- SQL 一律用 `?` 參數。每筆資料都會執行的 SQL 用 `store.js` 的 `stmt(db, sql)`（會快取，不用每次重新解析）。
- 時間用 `src/shared/time.js` 的 `taipeiTime()`，不要自己寫 `toLocaleString`。
- 雲端日誌不能印出活動或職缺名稱（`crawler.js` 的 `ON_CI`）。
