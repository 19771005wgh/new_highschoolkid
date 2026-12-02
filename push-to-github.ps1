<#
.SYNOPSIS
  115 學年度高一新生網路報到系統 — 一鍵推送至 GitHub（含資安預檢）
.DESCRIPTION
  1. 檢查 student/index.html 的 API_URL 是否仍為佔位文字（黃字提醒，不阻擋測試推送）
  2. 檢查工作目錄與暫存區是否誤含 .csv / .xlsx / 證件圖片 / 金鑰等敏感檔案
  3. 自動初始化 Git（若尚未建立）、設定 main 分支與 origin 遠端、提交並推送至 GitHub
#>

[CmdletBinding()]
param(
  [string]$RemoteUrl = '',
  [string]$CommitMessage = ''
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ProjectRoot

Write-Host ''
Write-Host '================================================================' -ForegroundColor Cyan
Write-Host '  115 學年度高一新生網路報到系統 — GitHub 一鍵推送工具' -ForegroundColor Cyan
Write-Host '================================================================' -ForegroundColor Cyan
Write-Host ''

# 0. 確認 Git 已安裝
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host '[錯誤] 找不到 git 指令，請先安裝 Git for Windows 後再試。' -ForegroundColor Red
  exit 1
}

# 1. 檢查 student/index.html 的 API_URL 是否仍為佔位字樣
$studentHtmlPath = Join-Path $ProjectRoot 'student\index.html'
if (Test-Path $studentHtmlPath) {
  $htmlContent = Get-Content -Path $studentHtmlPath -Raw -Encoding UTF8
  if ($htmlContent -match '請填入部署後的StudentAPI網址') {
    Write-Host '[提醒] student/index.html 內的 API_URL 目前仍為佔位字樣「請填入部署後的StudentAPI網址」。' -ForegroundColor Yellow
    Write-Host '       若您只是先測試發布 GitHub Pages，可先繼續推送，之後部署完 StudentAPI.gs 再更新網址重推。' -ForegroundColor Yellow
    $ans = Read-Host '是否仍要繼續推送？(Y/N，預設 Y)'
    if ($ans -and ($ans.Trim().ToUpper() -ne 'Y')) {
      Write-Host '已取消推送。請先更新 student/index.html 的 API_URL 後再重新執行。' -ForegroundColor Yellow
      exit 0
    }
    Write-Host ''
  }
} else {
  Write-Host '[錯誤] 找不到 student\index.html，請確認腳本位於專案根目錄。' -ForegroundColor Red
  exit 1
}

# 2. 初始化本地 Git 儲存庫（若尚未初始化）
if (-not (Test-Path (Join-Path $ProjectRoot '.git'))) {
  Write-Host '[資訊] 尚未建立本地 Git 儲存庫，正在初始化 main 分支...' -ForegroundColor Cyan
  git init -b main | Out-Null
}

# 確保使用 main 分支
$currentBranch = (git rev-parse --abbrev-ref HEAD 2>$null)
if ($LASTEXITCODE -eq 0 -and $currentBranch -and $currentBranch -ne 'main') {
  Write-Host "[資訊] 目前分支為 $currentBranch，切換／重新命名為 main..." -ForegroundColor Cyan
  git branch -M main
}

# 3. 資安預檢：掃描未忽略且待提交／追蹤之敏感檔案
$sensitivePattern = '(?i)(\.(csv|tsv|xlsx|xls|xlsm|ods|pdf|jpe?g|png|gif|webp|bmp|heic|heif|zip|7z|rar|key|pem|p12|pfx)|(^|/)(\.env(\..+)?|credentials\.json|token\.json))$'

$candidateFiles = @()
$statusLines = git status --porcelain -uall
if ($statusLines) {
  foreach ($line in $statusLines) {
    if ($line.Length -gt 3) {
      $filePath = $line.Substring(3).Trim().Trim('"')
      $candidateFiles += $filePath
    }
  }
}
$trackedFiles = git ls-files
if ($trackedFiles) {
  $candidateFiles += $trackedFiles
}

$flagged = $candidateFiles | Sort-Object -Unique | Where-Object { $_ -match $sensitivePattern }
if ($flagged -and $flagged.Count -gt 0) {
  Write-Host '[資安阻擋] 偵測到以下疑似含個資或敏感檔案位於 Git 追蹤／待提交清單中，已中止推送：' -ForegroundColor Red
  foreach ($f in $flagged) {
    Write-Host "  - $f" -ForegroundColor Red
  }
  Write-Host '請立即將敏感檔案移出本專案目錄（或從 git 暫存區移除）後再執行！' -ForegroundColor Red
  exit 1
}
Write-Host '[資安檢核通過] 未偵測到 .csv / .xlsx / 證件圖片 / 金鑰等敏感檔案。' -ForegroundColor Green

# 4. 檢查並設定 origin 遠端網址
$existingOrigin = (git remote get-url origin 2>$null)
if (-not $existingOrigin) {
  if (-not $RemoteUrl) {
    Write-Host ''
    Write-Host '請輸入您的 GitHub Repository 網址（例：https://github.com/your-org/cgsh-115-checkin.git）：' -ForegroundColor Cyan
    $RemoteUrl = (Read-Host 'GitHub Repo URL').Trim()
  }
  if (-not $RemoteUrl) {
    Write-Host '[錯誤] 未輸入 GitHub Repository 網址，已中止推送。' -ForegroundColor Red
    exit 1
  }
  git remote add origin $RemoteUrl
  Write-Host "[資訊] 已設定遠端 origin：$RemoteUrl" -ForegroundColor Green
} else {
  Write-Host "[資訊] 目前遠端 origin：$existingOrigin" -ForegroundColor Cyan
  if ($RemoteUrl -and ($RemoteUrl -ne $existingOrigin)) {
    git remote set-url origin $RemoteUrl
    Write-Host "[資訊] 已更新遠端 origin：$RemoteUrl" -ForegroundColor Green
  }
}

# 5. 加入變更並建立 Commit（若有未提交變更）
git add -A

# 二次確認暫存區無敏感檔案
$stagedFiles = git diff --cached --name-only
$stagedFlagged = $stagedFiles | Where-Object { $_ -match $sensitivePattern }
if ($stagedFlagged -and $stagedFlagged.Count -gt 0) {
  Write-Host '[資安阻擋] 暫存區發現敏感檔案，已取消暫存並中止推送：' -ForegroundColor Red
  foreach ($f in $stagedFlagged) {
    Write-Host "  - $f" -ForegroundColor Red
  }
  git reset | Out-Null
  exit 1
}

if ($stagedFiles -and $stagedFiles.Count -gt 0) {
  if (-not $CommitMessage) {
    $defaultMsg = "Update check-in portal ($(Get-Date -Format 'yyyy-MM-dd HH:mm'))"
    $inputMsg = (Read-Host "請輸入本次提交訊息（直接按 Enter 使用預設：$defaultMsg）").Trim()
    $CommitMessage = if ($inputMsg) { $inputMsg } else { $defaultMsg }
  }
  git commit -m $CommitMessage
  if ($LASTEXITCODE -ne 0) {
    Write-Host '[錯誤] git commit 失敗，請確認已設定 git user.name 與 user.email。' -ForegroundColor Red
    exit 1
  }
} else {
  Write-Host '[資訊] 工作目錄無新增未提交變更，將直接推送現有 main 分支。' -ForegroundColor Cyan
}

# 6. 推送至 GitHub main 分支
Write-Host ''
Write-Host '[執行] 正在推送至 origin main...' -ForegroundColor Cyan
git push -u origin main
if ($LASTEXITCODE -ne 0) {
  Write-Host '[錯誤] git push 失敗，請確認 GitHub 登入驗證狀態與 Repository 權限。' -ForegroundColor Red
  exit 1
}

Write-Host ''
Write-Host '================================================================' -ForegroundColor Green
Write-Host '  推送成功！' -ForegroundColor Green
Write-Host '  若為首次部署 GitHub Pages，請前往 GitHub Repository：' -ForegroundColor Green
Write-Host '    Settings -> Pages -> Build and deployment -> Source' -ForegroundColor White
Write-Host '    選擇「GitHub Actions」，系統將自動僅發布 student/ 頁面！' -ForegroundColor White
Write-Host '================================================================' -ForegroundColor Green
Write-Host ''
