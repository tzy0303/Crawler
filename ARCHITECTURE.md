# 架構說明

這份文件說明程式怎麼組成、資料怎麼流動、每個檔案負責什麼。要動手修改時，搭配 [DEVELOPMENT.md](DEVELOPMENT.md) 一起看。

## 技術

| 項目 | 用什麼（版本） | 為什麼 |
|---|---|---|
| 語言 | JavaScript（ES 模組） | 爬蟲、網頁、資料庫查詢用同一種語言；`src/shared/` 的查詢程式 Node 和瀏覽器共用 |
| 執行環境 | Node.js ≥ 22.13（GitHub Actions 用 24） | 用內建的 `node:sqlite`，不用另外裝資料庫 |
| 資料庫 | SQLite（Node：`node:sqlite`；瀏覽器：sql.js 1.10.3） | 一個檔案就是整個資料庫，可以加密放在 GitHub；瀏覽器下載後直接查 |
| 加密 | WebCrypto：AES-256-GCM + PBKDF2（60 萬次） | Node 和瀏覽器都有，不用額外套件；只有知道網站密碼的人看得到資料 |
| cheerio 1.2.0 | 解析 HTML | 讀列表頁、詳細頁、104 信件內容 |
| imapflow 2.10.0、mailparser 3.14.1 | 讀信箱、解析信件 | 104 職缺通知信 |
| playwright-core 1.65.1 | 用 Chrome 開網頁 | 要等 JavaScript 跑完才有內容的網站（ACCUPASS）；用電腦上已裝的 Chrome |
| GitHub Actions、GitHub Pages | 每日抓取、放網頁 | 免費，不需要一直開著的伺服器 |

## 資料夾

| 資料夾 | 放什麼 |
|---|---|
| `src/` | 入口指令（抓取、修正、匯出、加密、家裡電腦同步） |
| `src/core/` | 核心：抓取流程、連線、判斷新增修改、資料庫 |
| `src/adapters/` | 各網站的抓取與解析規則 |
| `src/shared/` | Node 和瀏覽器共用（查詢、加解密、台灣時間），不能用 `node:` 模組 |
| `public/` | 網頁（匯出時複製到 `_site/`） |
| `scripts/` | 家裡電腦的排程安裝／移除 |
| `test/` | 測試與測試用的網頁片段 |
| `mail/` | 手動下載的 104 通知信 .eml（.eml 不進版控） |
| `.github/workflows/` | 每日抓取 |
| `data/`（不進版控） | 本機資料庫（`crawler.db`、家裡電腦的 `beclass.db`）、`backups/` 備份、`logs/YYYY-MM.log` 日誌（保留 12 個月） |
| `_site/`、`_site_test/`（不進版控） | `export.js` 產生的網頁（`.gitignore` 另外列了 `db/`，目前沒有程式用到） |

## 一、整體流程

```
                 ┌──────────────── 家裡電腦（Windows 工作排程，每天 06:00）────────────────┐
                 │ src/beclass-sync.js                                                     │
                 │   crawl.js --site beclass → backfill.js → fragment.js export            │
                 │   → 加密 → GitHub API 推到 data-beclass 分支 → 通知雲端執行 workflow      │
                 └─────────────────────────────────────────────────────────────────────────┘
                                                │
                                                ▼
┌──────────────────────── GitHub Actions（.github/workflows/crawl.yml，每天 06:30）─────────────────────────┐
│ 1. npm test（失敗就停）                                                                                   │
│ 2. 從 data 分支取回 crawler.db.enc → secure.js decrypt                                                    │
│ 3. backfill.js（一次性修正）→ crawl.js --skip beclass（抓其他網站、讀 104 信）                              │
│ 4. fragment.js merge（併入家裡電腦的 BeClass）→ backfill.js（補衍生欄位）                                  │
│ 5. 筆數少了 10% 以上就停；否則 secure.js encrypt → 強制推回 data 分支（只留最新一份）                        │
│ 6. export.js → _site/（網頁 + 加密資料包 data.enc）→ quality.js 檢查 → 發佈 GitHub Pages                   │
│ 7. 有問題就開 Issue 通知                                                                                  │
└───────────────────────────────────────────────────────────────────────────────────────────────────────────┘
                                                │
                                                ▼
                    瀏覽器：public/app.js 下載 data.enc → 輸入網站密碼解密 → sql.js 在瀏覽器裡查詢
```

沒有一直開著的伺服器。資料庫是一個 SQLite 檔案，平常加密放在 GitHub 的 `data` 分支。

## 二、一次抓取的資料流（src/core/crawler.js 的 runCrawl）

```
adapter.listUrl(page) ──fetch──▶ HTML ──adapter.parseList──▶ [{ name, url, sourceId, fields }]
                                                                   │（每一筆）
                          adapter.parseDetail(詳細頁 HTML) ◀──fetch─┘
                                       │
                                       ▼
          extract.addDerivedFields：補「地點」「地區」「縣市」
                                       │
                                       ▼
          differ.upsertEvent：找資料庫裡的同一筆 → 新增 / 修改（寫修改紀錄）/ 沒變
                                       │
                                       ▼
          fields.recomputeSiteFields：重算這個網站有哪些欄位、型別 → 網頁上的篩選條件
```

- 有 `collect()` 的 adapter（104 通知信、IT 邦幫忙、ACCUPASS）不翻頁，`collect()` 直接回傳所有項目。
- 增量抓取：連續 2 頁沒有新增或修改就停。第一次抓取用 `initialPages`，`--full` 抓到最後一頁。
- 抓取方式：一般網站用 `core/fetcher.js`（Node 的 fetch）；設定 `browser: true` 的網站用 `core/browser.js`（真的 Chrome）。兩者共用同一個速率限制（每秒 1 個請求）。

## 三、「同一筆」與「修改」的判斷（src/core/differ.js）

1. 用網站 ID（`source_id`）找：BeClass 的 rid、104 職缺代碼、活動網址。找到就是同一筆，改標題算修改。
2. 找不到時用**比對鍵** `match_key = JSON [公司（作者）, 正規化標題]` 找：網站重開換了 ID 也能接回原本那筆。
3. 內容雜湊（`content_hash`）只算穩定欄位：`volatileFields`（每天會變的剩餘名額等）和衍生欄位（縣市、地區）不算。
4. 只是多了原本沒有的欄位（∅ → 有值）不算修改。
5. 104 通知信是特例（`sequence`）：同一職缺每一天收到通知就算一次更新。

## 四、資料庫（src/core/store.js）

| 資料表 | 內容 |
|---|---|
| `sites` | 網站 id、名稱、網址 |
| `events` | 每一筆活動／職缺：名稱、網址、`source_id`、`match_key`、`fields_json`（網站欄位，JSON）、`description`、`content_hash`、`created_at`（首次出現）、`updated_at`（最近一次修改）、`last_seen_at`（最後看到）、`created_run` / `updated_run`（哪一次抓取） |
| `event_history` | 每次修改改了什麼：`changes_json = { 欄位: { from, to } }` |
| `site_fields` | 每個網站的欄位統計：型別（date / number / enum / tags / text）、出現率、可不可以篩選、常見值 |
| `crawl_runs` | 每次抓取的時間、狀態、頁數、新增數、修改數、錯誤訊息 |
| `migrations` | `backfill.js` 的一次性修正跑過哪些 |

- 時間一律存成台灣時間字串 `YYYY-MM-DD HH:mm:ss`（`src/shared/time.js`），可以直接用字串比大小。
- 欄位存在 `fields_json` 裡，所以不同網站可以有完全不同的欄位，不用改資料表。查詢時用 SQLite 的 `json_extract`。
- 舊版資料庫的升級寫在 `openDb` → `migrateEvents`，每次開啟都會檢查，做過的不會再做。
- 索引：`idx_events_match_title` 是「運算式索引」，運算式必須和 `differ.js` 的 `findExisting` 查詢寫得一模一樣才會被用到。

## 五、檔案用途

### 入口指令（src/）

| 檔案 | 用途 | 誰執行 |
|---|---|---|
| `crawl.js` | 抓取：`--site`、`--skip`、`--pages`、`--full` | workflow、家裡電腦、手動 |
| `backfill.js` | 一次性資料修正 + 重算衍生欄位 | workflow、家裡電腦 |
| `fragment.js` | 匯出單一網站的資料片段 / 把片段併進主資料庫 | 家裡電腦（export）、workflow（merge） |
| `beclass-sync.js` | 家裡電腦的每日流程（抓 → 匯出 → 推到 GitHub → 備份） | Windows 工作排程 |
| `export.js` | 產生 GitHub Pages 網站（加密資料包） | workflow |
| `secure.js` | 資料庫檔案加密／解密 | workflow、手動還原 |
| `quality.js` | 資料品質檢查（填寫率大幅下降、抓到 0 筆） | workflow |
| `db-count.js` | 印出活動筆數（存回前的安全檢查） | workflow |
| `config.js` | 讀 `config.json`、寫日誌（`logs/YYYY-MM.log`，保留 12 個月） | 被上面各檔案 import |

### 核心模組（src/core/）

| 檔案 | 負責 | 依賴 |
|---|---|---|
| `crawler.js` | 一次抓取的流程（翻頁、詳細頁、停止條件、統計） | fetcher / browser、extract、differ、fields、store |
| `fetcher.js` | 一般抓取：速率限制、重試、轉址、大小上限、編碼判斷、擋內部網路（SSRF）、轉址過的網頁加 `<base>` | challenge |
| `browser.js` | 用 Chrome 抓（playwright-core）；每個請求和每一跳轉址都由程式代為連線並檢查內部網路 | fetcher、challenge |
| `challenge.js` | 判斷「請確認你是真人」頁面：偵測到就停，不繞過 | 無 |
| `extract.js` | 「標籤：值」抽取、名稱正規化、縣市／地區推算、衍生欄位 | 無 |
| `differ.js` | 判斷同一筆、新增／修改、寫修改紀錄 | extract、store |
| `fields.js` | 欄位型別推斷、可篩選欄位統計 | extract、store、shared/query |
| `store.js` | 開資料庫、建表、舊版升級、交易 `tx`、SQL 快取 `stmt` | differ（matchKey）、shared/time |
| `merge.js` | 把另一個資料庫的網站資料整批併進來；片段筆數少於主資料庫一半（含 0 筆）就不合併 | store |
| `github.js` | GitHub API（推分支、下載檔案、觸發 workflow） | 無 |
| `sites-file.js` | 讀寫 `sites.json` | 無 |
| `fsutil.js` | 刪除／複製資料夾（Node 25 在 Windows 中文路徑的 rmSync 會當掉）；`unsafeOutputDir` 檢查匯出資料夾能不能整個刪掉 | 無 |

### 網站轉接器（src/adapters/）

每個網站一個 adapter，負責「網址怎麼組、HTML 怎麼解析」，其他流程共用。

| 檔案 | 網站 | 方式 |
|---|---|---|
| `beclass.js` | BeClass | 列表頁翻頁 + 詳細頁；被擋時改讀官方 RSS |
| `mail104.js` | 104 職缺 | 讀 IMAP 信箱或 `mail/*.eml` 的職缺通知信（`collect`） |
| `ithelp.js` | IT 邦幫忙 | 讀最新文章，依主題＋作者合成一筆（`collect`） |
| `accupass.js` | ACCUPASS | 讀官方網站地圖最近幾天新建的活動（`collect`） |
| `generic.js` | 網頁上新增的網站 | 自動判斷活動連結規則與分頁；有 JSON-LD 活動資料就用它 |
| `index.js` | 註冊表 | 內建網站 + `sites.json` 的網站 → `loadSites()` |

Adapter 介面：

```js
{
  id, name, baseUrl,
  volatileFields: [],            // 每天會變、不算修改的欄位
  listUrl(page) → 網址 | null,    // 翻頁型
  parseList(html, url) → { items: [{ name, url, sourceId, fields }], totalPages },
  parseDetail(html, url) → { name?, fields, description?, owner? },   // 可省略
  collect(opts) → items,          // 不翻頁的來源（有它就不用 listUrl / parseList）
  fallback: { url, parse(xml) },  // 列表頁被擋時的備援（例如 RSS），選填
  browser: false,                 // true = 用真的瀏覽器抓
}
```

### Node 和瀏覽器共用（src/shared/）

`export.js` 會把整個資料夾複製到網站的 `shared/`，所以這裡的檔案**不能** import `node:` 開頭的模組。

| 檔案 | 用途 |
|---|---|
| `query.js` | 活動列表查詢與篩選、單筆詳情、抓取紀錄、統計 |
| `crypto.js` | AES-256-GCM 加解密（WebCrypto），PBKDF2 推導金鑰 |
| `time.js` | 台灣時間字串 |

### 網頁（public/）

- `index.html`：版面與樣式，有嚴格的內容安全政策（CSP）。改了 `app.js` 要換 `app.js?v=` 的版本號。
- `app.js`：登入解密、用 sql.js 查詢、篩選、篩選紀錄、下載 CSV/JSON、網站管理（透過 GitHub API 改 `sites.json`）。

### 設定

| 檔案 | 用途 |
|---|---|
| `config.json` | 內建網站的開關、頁數；網頁保留天數 |
| `sites.json` | 網頁上新增的網站（也可以直接編輯）；`id` 是 `accupass-com` 的會用 ACCUPASS 專用 adapter |
| `.env` | 本機的密碼與權杖（不進 git），範本在 `.env.example` |
| `.gitignore` | 不進版控：node_modules、data、db、_site、_site_test、.env、mail/*.eml |
| `package.json` | 套件、指令（`npm test`、`npm run crawl` 等）、Node 版本要求 |
| `package-lock.json` | 自動產生：鎖定套件的確切版本 |

### 其他

| 檔案 | 用途 |
|---|---|
| `scripts/install-beclass-task.ps1` | 在家裡電腦建立每天 06:00 執行 `src/beclass-sync.js` 的工作排程（先檢查 `.env` 有必要設定） |
| `scripts/uninstall-beclass-task.ps1` | 移除上面的排程 |
| `scripts/uninstall-runner.ps1` | 移除以前用的 GitHub self-hosted runner（已改用工作排程，只在清理舊電腦時用） |
| `mail/README.txt` | 說明怎麼把 104 通知信的 .eml 放進 `mail/` |
| `test/adapters.test.js` | 各網站的解析（BeClass、通用網站、IT 邦幫忙、ACCUPASS）、真人驗證頁、改讀 RSS |
| `test/mail104.test.js` | 104 通知信、企業邀請信、配對日報的解析與計數 |
| `test/store.test.js` | 新增／修改判斷、比對鍵、欄位統計、合併、舊資料庫升級、資料品質、索引 |
| `test/query.test.js` | 網頁查詢：依欄位排序、「新」「改」標記 |
| `test/security.test.js` | 網站密碼與加密資料包、SSRF、匯出資料夾保護 |
| `test/github.test.js` | GitHub API：建立分支、重新啟用 workflow、下載檔案 |
| `test/utils.test.js` | 日誌清理、台灣時間 |
| `test/redirect.test.js` | 轉址不能繞過「不連內網」：兩台本機假伺服器，測一般抓取和瀏覽器抓取、轉址到別的路徑後相對連結正確（沒有 Chrome 的電腦跳過瀏覽器那個） |
| `test/regressions.test.js` | 2026-12-25 第二輪找到的問題，每項一個修正前會失敗的測試 |
| `test/fixtures/`（3 個 .html） | 測試資料：BeClass 舊版列表、2026-11 新版列表、詳細頁的真實結構節錄 |

### 文件

| 檔案 | 內容 |
|---|---|
| `README.md` | 功能、使用方式、第一次設定 |
| `ARCHITECTURE.md` | 本文件 |
| `DEVELOPMENT.md` | 怎麼改、測試、除錯、回復 |
| `SECURITY.md` | 安全設計、檢查發現、接受的風險 |
| `PROJECT_AUDIT.md` | 2026-12-25 全面檢查發現的問題 |
| `TODO.md` | 待辦（P0～P4） |
| `OPTIMIZATION_LOG.md` | 每項修改：原因、做法、驗證、實測數據 |
| `WORK_PROGRESS.md` | 2026-12-25 工作進度與 Git 基準 |
| `PLAN.md` | 早期的規劃（歷史紀錄，和現況不一定相同） |

## 六、模組依賴方向

```
入口指令（crawl / backfill / export / fragment / beclass-sync）
        │
        ├──▶ adapters/* ──▶ core/extract、core/fetcher
        │
        └──▶ core/crawler ──▶ core/differ ──▶ core/store ──▶ shared/time
                          └─▶ core/fields ──▶ shared/query ──▶ shared/time
```

`core/store.js` 和 `core/differ.js` 互相 import（store 用 differ 的 `matchKey` 做升級，differ 用 store 的 `now`、`stmt`）。ES 模組可以這樣做，因為它們只在函式被呼叫時才用到對方，不在載入時用。

## 七、啟動、測試、部署（詳細步驟見 DEVELOPMENT.md）

```bash
npm install                                # 第一次，或 package.json 改過之後
npm test                                   # 全部測試（在這台電腦大多時間花在載入套件）
npm run crawl -- --site ithelp             # 本機抓一個網站，存到 data/crawler.db（會讀 .env）
node src/export.js _site                   # 產生網頁到 _site/（.env 有 SITE_PASSWORD 就加密）
```

- **雲端**：推到 `main` 且動到 `src/`、`public/`、`sites.json`、`config.json` 或 workflow 時，GitHub Actions 會自動執行一次抓取並發佈網頁；也可以在 Actions 頁面手動執行。
- **家裡電腦**：工作排程執行的是本機資料夾裡的程式，存檔或 `git pull` 後，下一次 06:00 就會用新的程式。
- **回復**：已推的程式用 `git revert`，不要 `push --force`；資料庫用 Actions 的 Artifacts 或 `data/backups/` 的備份（DEVELOPMENT.md 第 8 節）。
