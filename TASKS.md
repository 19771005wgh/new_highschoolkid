# 開發進度與跨機交接清單（TASKS）

> 本文件用於追蹤 **new_highschoolkid（115 學年度高一新生網路報到系統）** 目前開發階段、已完成項目、下一步待辦清單與最後操作環境，確保「學校桌電」與「家裡筆電」無縫接軌。

---

## 1. 目前交接狀態摘要

- **目前開發階段**：正式版程式碼與研習沙盒包開發完成，待完成雲端 GAS 部署、串接 `API_URL` 與上線前資安驗收；跨機私人 GitHub 協作接軌完成
- **最後更新時間**：2026-12-11 08:56 (UTC+8)
- **最後操作環境**：`待確認（請於下次收工前標註：學校桌電 或 家裡筆電）`
- **協作頻道**：Slack `Big_Hui` / `🔒 #ai-development`（Channel ID: `C0CLDE23606`）

---

## 2. 已完成項目

- [x] 完成學生端單檔零 CDN 報到頁（`student/index.html`：自動壓縮 ≤500KB、戶口名簿紅字浮水印、零 Storage 殘留）
- [x] 完成學生端獨立 GAS API（`gas-student/StudentAPI.gs`：防暴力破解鎖定、`LockService` 排隊、嚴格姓名隱碼）
- [x] 完成管理端獨立 GAS 後台（`gas-admin/AdminAPI.gs` + `Admin.html`：校內網域白名單、三級 RBAC、防 IDOR Base64 審圖）
- [x] 完成 `conference-demo/` 會議分享研習沙盒包與講師實戰手冊
- [x] 完成 `push-to-github.ps1` 資安預檢腳本與 `.github/workflows/deploy-pages.yml` 工作流
- [x] 建立專案交接記憶檔（`PRD.md`、`ARCHITECTURE.md`、`TASKS.md`）與工作流規則檔（`GEMINI.md`）
- [x] 建立 GitHub Private 遠端倉庫並完成本機程式碼、研習包與交接文件推送

---

## 3. 下一步待辦清單（Next Steps）

- [ ] **建立正式／測試 Google 雲端資源**：依 `README.md` 第二章建立私人試算表與兩個私人 Drive 資料夾，執行 `setupSpreadsheetTemplate()` 初始化 3 張工作表。
- [ ] **部署雙獨立 GAS Web App**：分別部署 `gas-student/StudentAPI.gs`（所有人）與 `gas-admin/AdminAPI.gs + Admin.html`（僅限校內網域），並完成健康檢查。
- [ ] **規劃 GitHub Pages 公開發布策略並串接 `API_URL`**：將 `student/index.html` 內的 `API_URL` 換成部署後的學生端 `/exec` 網址（注意：目前本倉庫設為 Private 供跨機開發同步，正式開放家長報到前須確認 GitHub Pages 公開部署方案）。
- [ ] **完成上線前資安與功能驗收**：依 `README.md` 第五章逐項驗證 A／B／C 檢核表（含 5 次鎖定、`僅電訪` 隔離與 IDOR 抽測）。
- [ ] **確認最後操作環境**：補上目前這台電腦是「學校桌電」或「家裡筆電」。

---

## 4. 跨電腦交接日誌

| 日期時間 | 操作環境 | 本次完成摘要 | 備註 / 下一步 |
| :--- | :--- | :--- | :--- |
| 2026-12-11 08:56 | 待確認（學校桌電／家裡筆電） | 建立 `PRD.md`、`ARCHITECTURE.md`、`TASKS.md`、`GEMINI.md`，納入 `conference-demo/` 研習包（自動排除 `.csv`），並推送至 GitHub Private 倉庫 | 進行 GAS 測試部署與確認 GitHub Pages 對外發布方案 |
