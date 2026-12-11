# 產品需求文件（PRD）

> 本文件用於記錄 **new_highschoolkid（115 學年度高一新生網路報到系統）** 之定案產品需求、功能清單與資料結構。所有於 Slack `#ai-development`（Channel ID: `C0CLDE23606`）與 ChatGPT、Gemini 討論定案的新需求，皆須同步更新至本文件，並以**已定案規格**作為開發依據。

---

## 1. 專案基本資訊

- **專案名稱**：`new_highschoolkid`（臺中市立中港高級中學 115 學年度高一新生網路報到系統，含跨校研習沙盒體驗包 `conference-demo`）
- **協作頻道**：Slack `Big_Hui` / `🔒 #ai-development`（Channel ID: `C0CLDE23606`）
- **協作模式**：Slack 雙 AI 協作（ChatGPT 規劃與審查 × Gemini / Antigravity 實作與修正 × 人工核准）
- **最後更新**：2026-12-11

---

## 2. 產品目標與核心價值

1. **家長與新生免登入 Google 帳號的手機優先報到**：透過靜態前端（`student/index.html`）搭配報到編號＋身分證號驗證，大幅降低家長報到門檻。
2. **前端自動壓縮與防偽浮水印**：手機拍照自動縮放壓縮至 ≤ 500KB JPG，戶口名簿自動由瀏覽器 Canvas 斜角壓印半透明紅字浮水印，減輕雲端負擔並強化個資防挪用保護。
3. **校內註冊組與電訪團隊三級權限管理**：管理端限定校內 Google Workspace 網域與白名單帳號，區分 `管理員`、`審核與電訪`、`僅電訪` 三級權限，支援左右對照審圖、補件紅字提醒、電訪進度追蹤與審核通過鎖定。
4. **獨立研習展示沙盒與跨機協作**：內建與正式環境完全隔離的 `conference-demo/` 研習體驗包，並透過私人 GitHub 倉庫與交接記憶檔支援學校桌電與家裡筆電無縫接續開發。

---

## 3. 定案功能清單

| 編號 | 功能名稱 | 需求說明 | 來源 / 規格依據 | 優先級 | 狀態 |
| :--- | :--- | :--- | :--- | :---: | :---: |
| CHK-01 | 學生端手機報到網頁 | 單檔零 CDN（`student/index.html`），身分證僅存記憶體、自動壓縮 ≤500KB、戶口名簿斜角紅字浮水印、時間戳記報到憑證 | `student/index.html`、`README.md` | P0 | 程式碼完成（待填入正式 `API_URL`） |
| CHK-02 | 學生端獨立 GAS API | `gas-student/StudentAPI.gs`，開放所有人存取、5 次錯鎖 15 分鐘、`LockService` 防撞車、姓名隱碼與最小揭露 | `gas-student/StudentAPI.gs` | P0 | 程式碼完成（待部署並填入 `SPREADSHEET_ID`） |
| CHK-03 | 管理端獨立 GAS 後台 | `gas-admin/AdminAPI.gs` + `Admin.html`，限定校內網域＋白名單、三級 RBAC、防 IDOR 轉 Base64 審圖與電訪催收 | `gas-admin/` | P0 | 程式碼完成（待部署與驗收） |
| CHK-04 | 研習分享沙盒包 | `conference-demo/`（`AdminDemoAPI.gs` + `AdminDemo.html` + 講師手冊），提供外校研習通行碼體驗與 60 筆假名冊初始化 | `conference-demo/CONFERENCE_GUIDE.md` | P1 | 已完成 |
| CHK-05 | 資安預檢推送與 Pages 自動部署 | `push-to-github.ps1` 資安預檢腳本與 `.github/workflows/deploy-pages.yml`（僅發布 `student/`） | `push-to-github.ps1`、`.github/workflows/` | P1 | 已完成 |
| COLLAB-01 | 跨機 Git 同步與雙 AI 交接規則 | 建立私人 GitHub 倉庫與 `PRD.md` / `ARCHITECTURE.md` / `TASKS.md` / `GEMINI.md` | 2026-12-11 指令 | P1 | 建置完成 |

---

## 4. 資料結構規格

### 4.1 Google 試算表三張核心工作表（詳見 `README.md` 第 2.3 節）

| 工作表名稱 | 欄位範圍 | 用途與關鍵規則 |
| :--- | :---: | :--- |
| **`報到主表`** | A～P（16 欄，0-based 嚴格鎖定） | A～D 事前匯入（報到編號、身分證號、姓名、電話）；E～M 學生報到寫入（英文名、Email、預分班群、本土語、意向書/戶口名簿 FileID、報到狀態、更新時間）；N～P 管理端維護（審核狀態、電訪進度、備註） |
| **`授權名單`** | A～C（3 欄） | 校內 Email（不分大小寫）、稱呼、角色（`管理員` / `審核與電訪` / `僅電訪`） |
| **`系統設定`** | A～C（鍵值表） | `START_TIME`、`END_TIME`、`FOLDER_ID_INTENT`、`FOLDER_ID_HOUSEHOLD`、`WATERMARK_TEXT` |

### 4.2 選項白名單（前後端鎖定一致）

- **預分班群**：`理工農醫`、`文史法商-財經商管`、`文史法商-文史法哲`
- **本土語選修意向**：`閩南語`、`客家語`、`臺灣手語`、`原住民族語`、`閩東語`
- **資料審核狀態**：`待審核`、`審核通過`（鎖定學生表單）、`需補件`
- **電訪進度**：`未聯繫`、`無人接聽`、`已通知待補`、`確定放棄`

---

## 5. 限制與安全原則

- **真實個資與名冊零入版控**：嚴禁將新生錄取名冊（`.csv` / `.xlsx`）、證件照片（`.jpg` / `.pdf`）、正式試算表 ID、Drive 資料夾 ID 或憑證上傳至 GitHub 或貼入 Slack。
- **私人雲端硬碟零對外共用**：意向書與戶口名簿 Drive 資料夾僅限註冊組長本人存取，管理端審圖須經後端 RBAC 與 IDOR 驗證後轉 Base64 回傳。
- **研習環境實體隔離**：`conference-demo/` 僅可連接研習專用假資料試算表，絕不可填入正式校務試算表 ID。
- **報到後銷毀 SOP**：正式報到作業結束後須依 `README.md` 第六章執行離線加密備份與雲端銷毀。

---

## 6. 需求變更紀錄

| 日期 | 版本 | 變更說明 | 決議來源 |
| :--- | :---: | :--- | :--- |
| 2026-11-26 | v1.0 | 完成學生端、管理端雙 GAS 架構、GitHub Pages 工作流與推送資安預檢腳本 | Initial commit |
| 2026-12-01 | v1.1 | 新增 `conference-demo/` 會議分享研習沙盒包與講師實戰手冊 | 本機開發新增 |
| 2026-12-11 | v1.2 | 初始化 `PRD.md`、`ARCHITECTURE.md`、`TASKS.md`、`GEMINI.md` 並建立私人 GitHub 倉庫同步 | 2026-12-11 協作指令 |
