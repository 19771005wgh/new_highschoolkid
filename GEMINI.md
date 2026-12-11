# 專案工作流與雙 AI 協作規範（GEMINI.md）

本專案（**new_highschoolkid — 115 學年度高一新生網路報到系統**）採用「**Slack 雙 AI 協作（ChatGPT × Gemini / Antigravity）**」與「**學校桌電／家裡筆電跨機無縫接軌**」工作流。

## 專案核心參考資訊

- **Slack 協作頻道**：`#ai-development`（Channel ID：`C0CLDE23606`）
- **專案交接記憶檔**（位於專案根目錄）：
  - `PRD.md`：定案產品需求、功能清單與資料結構
  - `ARCHITECTURE.md`：系統技術架構、API 串接與設計決策
  - `TASKS.md`：目前開發階段、已完成項目、下一步待辦與最後操作環境

---

## 固定工作流規範

### 1. 當使用者說「開始工作」或「接續進度」時
必須主動依序執行以下動作：
1. **同步最新程式碼與文件**：執行 `git pull`（若發生合併衝突或遠端異常，立即向使用者回報並暫停覆寫）。
2. **載入專案記憶**：讀取根目錄的 `PRD.md`、`ARCHITECTURE.md` 與 `TASKS.md`。
3. **進度簡報**：向使用者精簡回報：
   - 最後操作環境（學校桌電／家裡筆電）與最後更新時間
   - 目前開發階段與已完成項目
   - 下一步最優先的待辦事項，確認是否立即開始執行

### 2. 當使用者說「準備換電腦」或「收工同步」時
必須主動依序執行以下動作：
1. **更新交接清單**：自動更新 `TASKS.md`，寫入本次完成項目、下一步待辦清單、更新時間，並標註本次操作環境（`學校桌電` 或 `家裡筆電`；若對話中未提及目前電腦，先詢問確認或明確標註待確認），同時於跨電腦交接日誌追加一筆紀錄。
2. **Git 同步**：
   - 先檢查 `git status` 與 `git diff`，嚴格遵守 `.gitignore` 與 `push-to-github.ps1` 安全邊界，**絕對不可**提交新生名冊（`.csv`/`.xlsx`）、證件照片（`.jpg`/`.png`/`.pdf`）、真實 `SPREADSHEET_ID`、Drive Folder ID、`.env*` 或任何憑證／密碼／個資。
   - 若欲同步的檔案被 `.gitignore` 忽略，不可自行以 `git add -f` 強行推送，須提醒使用者確認 `.gitignore` 設定。
   - 確認安全後執行 `git add`、`git commit`（撰寫清楚的中文或雙語提交訊息）與 `git push`。
3. **Slack 進度回報**：透過 Slack MCP（`slack_post_message`）發送一則簡短進度摘要到 Channel ID `C0CLDE23606`（`#ai-development`），格式建議如下：
   ```text
   [收工同步][new_highschoolkid] 環境：<學校桌電/家裡筆電>
   - 本次完成：<重點摘要>
   - 下一步：<待辦事項>
   - Git 狀態：<已 push / 備註>
   ```

---

## 安全與協作守則

- **機密與個資不外洩**：不在 Slack、Git 提交或 Markdown 記憶檔中貼出 API Key、Token、密碼、正式 Google 試算表／資料夾 ID、學生姓名、身分證字號或聯絡電話。
- **正式與研習嚴格隔離**：`conference-demo/` 僅供假資料展示，絕不可填入正式校務試算表 ID。
- **規格以定案為準**：當 Slack 討論產出新決議時，先同步更新 `PRD.md` 與 `ARCHITECTURE.md` 並經負責人確認後，再修改正式程式碼。
