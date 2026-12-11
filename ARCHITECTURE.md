# 系統技術架構文件（ARCHITECTURE）

> 本文件記錄 **new_highschoolkid（115 學年度高一新生網路報到系統）** 之系統技術架構、雙 GAS 隔離部署設計、安全邊界與重要設計決策。完整部署與驗收清單另詳見 `README.md` 與 `conference-demo/CONFERENCE_GUIDE.md`。

---

## 1. 系統架構總覽

本系統採「**前後端分離 ＋ 學生端／管理端雙獨立 GAS Web App 隔離**」架構，確保家長免登入 Google 即可報到，同時保障校內私人雲端檔案與學生個資安全：

```mermaid
flowchart TB
    Student["新生與家長手機瀏覽器"] --> Pages["靜態網頁 student/index.html\n(零外部 CDN / Canvas 壓縮與浮水印)"]
    Pages -- "HTTPS POST (text/plain 避開 CORS 預檢)" --> SAPI["GAS Web App #1: gas-student/StudentAPI.gs\n(執行身分: 我 / 存取權: 所有人)"]
    SAPI --> Sheet[("私人 Google 試算表\n報到主表 / 授權名單 / 系統設定")]
    SAPI --> Drive[("私人 Google Drive\n意向書 / 戶口名簿，零對外共用")]
    Admin["校內註冊組與電訪團隊\n(Google Workspace 網域白名單)"] --> AAPI["GAS Web App #2: gas-admin/AdminAPI.gs + Admin.html\n(執行身分: 我 / 僅限校內網域)"]
    AAPI --> Sheet
    AAPI -- "RBAC + IDOR 驗證後轉 Base64" --> Drive
    Slack["Slack #ai-development\n(C0CLDE23606)"] <--> MCP["Slack MCP / Antigravity"]
```

---

## 2. 外部服務與 API 串接方式

| 服務 / 平台 | 串接方式 | 驗證 / 設定位置 | 備註 |
| :--- | :--- | :--- | :--- |
| **學生端靜態頁** | GitHub Pages（`.github/workflows/deploy-pages.yml` 僅打包 `student/`） | `student/index.html` → `API_URL`（目前為佔位字樣） | 注意：若採 GitHub Free 帳號，Private 倉庫無法直接啟用公開 GitHub Pages，正式上線對外開放時須切為僅含前端之公開發布策略或升級方案 |
| **學生端 GAS API** | 獨立 Apps Script Web App (`gas-student/StudentAPI.gs`) | 程式碼頂部 `SPREADSHEET_ID`（部署時填入，不提交真實 ID） | 存取權設為「所有人」；內建 5 次錯鎖 15 分鐘與 `LockService(15000)` |
| **管理端 GAS 後台** | 獨立 Apps Script Web App (`gas-admin/AdminAPI.gs` + `Admin.html`) | `授權名單` 工作表白名單 ＋ Google Workspace 校內網域 | 存取權嚴格設為「僅限校內網域」；非白名單不載入 `Admin.html` |
| **研習沙盒後台** | 獨立 Apps Script Web App (`conference-demo/AdminDemoAPI.gs` + `AdminDemo.html`) | 現場通行碼 `DEMO_PASSCODE`（預設 `115CGSH`） | 僅限連接研習專用假資料試算表，與正式環境實體隔離 |
| **GitHub（Private）** | HTTPS + Git Credential Manager | 遠端私人倉庫 `19771005wgh/new_highschoolkid` | 跨機程式碼同步用；搭配 `push-to-github.ps1` 資安預檢 |
| **Slack MCP** | MCP Server (`slack`) | 本機 MCP 設定 | 目標頻道 `C0CLDE23606`（`#ai-development`） |

---

## 3. 目錄結構與安全邊界

```text
new_highschoolkid/
├── PRD.md / ARCHITECTURE.md / TASKS.md / GEMINI.md   # 雙 AI 協作與跨機交接記憶檔
├── README.md                                         # 系統規格、部署指引、驗收表與銷毀 SOP
├── push-to-github.ps1                                # 含敏感檔掃描的推送腳本
├── .github/workflows/deploy-pages.yml                # GitHub Actions 僅發布 student/ 工作流
├── student/index.html                                # 學生端單檔靜態報到頁
├── gas-student/StudentAPI.gs                         # 學生端獨立 GAS API
├── gas-admin/                                        # 管理端獨立 GAS API 與後台頁
└── conference-demo/                                  # 會議分享研習沙盒包（不含正式資料）
```

**`.gitignore` 安全邊界**：
- **嚴格排除（絕不提交至 GitHub）**：所有名冊試算表（`*.csv`、`*.tsv`、`*.xlsx`、`*.xls`、`*.ods`）、證件影像與文件（`*.pdf`、`*.jpg`、`*.png`、`*.heic`、`*.docx` 等）、壓縮備份（`*.zip`、`*.7z`、`*.bak`）、金鑰憑證（`.env*`、`*.key`、`*.pem`、`credentials.json`、`token.json`）。
- **本機研習假名冊**：`conference-demo/demo-roster-D01-D60.csv` 依 `.gitignore` 規則不入版控，研習端可由 `AdminDemoAPI.gs` 的 `setupDemoSpreadsheet()` 一鍵自動生成相同 60 筆假資料。

---

## 4. 重要設計決策紀錄（ADR）

| 編號 | 日期 | 決策主題 | 決策內容與理由 | 狀態 |
| :--- | :--- | :--- | :--- | :---: |
| ADR-001 | 2026-11-26 | 學生端與管理端雙獨立 GAS 專案 | 學生端須開放「所有人」免登入，管理端須鎖定「校內網域」，實體拆分兩支 Web App 以落實最小權限 | 採用中 |
| ADR-002 | 2026-11-26 | 私人 Drive 零共用 ＋ Base64 代理審圖 | 避免開啟 Drive 連結共用造成證件外洩；管理端經 RBAC 與 IDOR 驗證後由後端讀取並轉 Base64 回傳 | 採用中 |
| ADR-003 | 2026-11-26 | 零外部 CDN ＋ 身分證純記憶體暫存 | 降低供應鏈風險並防止共用裝置殘留身分證號（不寫入 `localStorage` / `sessionStorage` / `Cookie`） | 採用中 |
| ADR-004 | 2026-12-01 | 獨立 `conference-demo` 通行碼沙盒 | 讓跨校研習與會者免加入校內網域即可體驗完整閉環，同時確保與校內正式資料零交叉 | 採用中 |
| ADR-005 | 2026-12-11 | 私人 GitHub 同步與四檔交接機制 | 建立 Private 倉庫並導入 `PRD.md`、`ARCHITECTURE.md`、`TASKS.md`、`GEMINI.md` 統一跨機工作流 | 採用中 |
