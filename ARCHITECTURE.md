# 架構說明

這份文件說明程式怎麼組成、資料怎麼流動、每個檔案負責什麼。要動手修改時，搭配 [DEVELOPMENT.md](DEVELOPMENT.md) 一起看。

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
| `fetcher.js` | 一般抓取：速率限制、重試、轉址、大小上限、編碼判斷、擋內部網路（SSRF） | challenge |
| `browser.js` | 用 Chrome 抓（playwright-core）；每個請求一樣檢查內部網路 | fetcher、challenge |
| `challenge.js` | 判斷「請確認你是真人」頁面：偵測到就停，不繞過 | 無 |
| `extract.js` | 「標籤：值」抽取、名稱正規化、縣市／地區推算、衍生欄位 | 無 |
| `differ.js` | 判斷同一筆、新增／修改、寫修改紀錄 | extract、store |
| `fields.js` | 欄位型別推斷、可篩選欄位統計 | extract、store、shared/query |
| `store.js` | 開資料庫、建表、舊版升級、交易 `tx`、SQL 快取 `stmt` | differ（matchKey）、shared/time |
| `merge.js` | 把另一個資料庫的網站資料整批併進來 | store |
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
