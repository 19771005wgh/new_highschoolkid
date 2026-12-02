/**
 * ============================================================================
 * 115 學年度高一新生網路報到系統 — 管理端後端 API (AdminAPI.gs)
 * ============================================================================
 * 部署設定（獨立 GAS Web App 專案，與學生端分離）：
 *   - 類型：網頁應用程式 (Web App)
 *   - 執行身分：我（註冊組長校內帳號）
 *   - 誰可以存取：僅限校內 Google Workspace 網域
 *
 * 資安與權限控管：
 *   1. 所有公開函式開頭皆呼叫 checkAuth()，比對「授權名單」白名單（不分大小寫）。
 *   2. doGet() 驗證失敗直接回傳「存取遭拒」HTML，絕不載入 Admin.html。
 *   3. RBAC 角色隔離：「僅電訪」角色隱藏 intentFileId 與 householdFileId、
 *      禁止呼叫 getPrivateImageBase64()、且不可變更 reviewStatus。
 *   4. 防 IDOR：getPrivateImageBase64() 嚴格驗證 fileId 確屬「報到主表」J/K 欄。
 *   5. 私人 Drive 完全不開共用，由後端轉為 Base64 DataURL 回傳。
 *   6. updateStudentRecord() 使用 LockService 防止併發覆寫。
 * ============================================================================
 */

// ==================== 基本設定 ====================
// 留空時自動取得綁定試算表 SpreadsheetApp.getActiveSpreadsheet()；
// 若採獨立 GAS 專案部署，請填入 Google 試算表 ID。
const SPREADSHEET_ID = '';

const SHEET_MAIN = '報到主表';
const SHEET_AUTH = '授權名單';
const SHEET_SETTINGS = '系統設定';
const TIMEZONE = 'Asia/Taipei';

// 授權角色常數
const ROLE_ADMIN = '管理員';
const ROLE_REVIEW_CALL = '審核與電訪';
const ROLE_CALL_ONLY = '僅電訪';
const ALLOWED_ROLES = [ROLE_ADMIN, ROLE_REVIEW_CALL, ROLE_CALL_ONLY];

// 允許之狀態值
const ALLOWED_REVIEW_STATUS = ['待審核', '審核通過', '需補件'];
const ALLOWED_CALL_STATUS = ['未聯繫', '無人接聽', '已通知待補', '確定放棄'];

// 報到主表 0-based 欄位索引（嚴格鎖定 A~P 欄）
const COL = {
  REG_ID: 0,           // A: 報到編號
  ID_NUMBER: 1,        // B: 身分證號（後台亦不回傳前端）
  NAME: 2,             // C: 學生姓名(全名)
  PHONE: 3,            // D: 聯絡電話
  ENGLISH_NAME: 4,     // E: 英文姓名
  EMAIL: 5,            // F: 電子信箱
  GROUP: 6,            // G: 預分班群
  LANG: 7,             // H: 本土語選修意向
  FAMILY_LANG: 8,      // I: 父母語系與國中修習紀錄
  INTENT_FILE_ID: 9,   // J: 意向書 FileID
  HOUSEHOLD_FILE_ID: 10, // K: 戶口名簿 FileID
  REG_STATUS: 11,      // L: 報到狀態
  LAST_UPDATED: 12,    // M: 最後更新時間
  REVIEW_STATUS: 13,   // N: 資料審核狀態（待審核/審核通過/需補件）
  CALL_STATUS: 14,     // O: 電訪進度（未聯繫/無人接聽/已通知待補/確定放棄）
  NOTE: 15             // P: 電訪與審核備註
};

// ==================== 1. 身分驗證 ====================

/**
 * 驗證目前存取者是否位於「授權名單」工作表白名單中（不分大小寫）
 * @returns {{ email: string, name: string, role: string }}
 * @throws {Error} 未授權或帳號無效時直接拋出例外
 */
function checkAuth() {
  const activeEmail = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  if (!activeEmail) {
    throw new Error('存取遭拒：無法辨識您的 Google 帳號，請使用校內帳號登入。');
  }

  const ss = getSpreadsheet_();
  const authSheet = ss.getSheetByName(SHEET_AUTH);
  if (!authSheet) {
    throw new Error('系統設定錯誤：找不到「授權名單」工作表。');
  }

  const lastRow = authSheet.getLastRow();
  if (lastRow < 2) {
    throw new Error('存取遭拒：授權名單尚未建立任何授權人員。');
  }

  const rows = authSheet.getRange(2, 1, lastRow - 1, 3).getDisplayValues();
  for (let i = 0; i < rows.length; i++) {
    const rowEmail = String(rows[i][0] || '').trim().toLowerCase();
    const rowName = String(rows[i][1] || '').trim();
    const rowRole = String(rows[i][2] || '').trim();

    if (rowEmail && rowEmail === activeEmail) {
      if (ALLOWED_ROLES.indexOf(rowRole) === -1) {
        throw new Error('存取遭拒：您的授權角色設定無效，請聯繫系統管理員。');
      }
      return {
        email: activeEmail,
        name: rowName || activeEmail.split('@')[0],
        role: rowRole
      };
    }
  }

  throw new Error('存取遭拒：您的帳號（' + activeEmail + '）不在授權名單中。');
}

// ==================== 2. Web App 進入點 ====================

/**
 * 管理後台進入點：驗證失敗直接回傳「存取遭拒」HTML，絕不載入 Admin.html
 */
function doGet() {
  try {
    checkAuth();
  } catch (err) {
    const currentEmail = String(Session.getActiveUser().getEmail() || '').trim();
    const safeEmail = escapeHtml_(currentEmail || '（未偵測到校內 Google 帳號）');
    const safeReason = escapeHtml_(err && err.message ? err.message : '您沒有權限存取此系統。');

    const deniedHtml = [
      '<!DOCTYPE html>',
      '<html lang="zh-Hant-TW">',
      '<head>',
      '  <meta charset="UTF-8" />',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
      '  <title>存取遭拒｜新生報到管理後台</title>',
      '  <style>',
      '    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Microsoft JhengHei", sans-serif; background: #f1f5f9; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 16px; box-sizing: border-box; }',
      '    .card { background: #ffffff; max-width: 460px; width: 100%; border-radius: 14px; padding: 32px 24px; box-shadow: 0 10px 30px rgba(15, 23, 42, 0.1); border-top: 5px solid #dc2626; text-align: center; }',
      '    h1 { margin: 0 0 12px; font-size: 1.35rem; color: #991b1b; }',
      '    p { margin: 8px 0; color: #475569; line-height: 1.6; font-size: 0.95rem; }',
      '    .meta { margin-top: 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 12px; font-size: 0.85rem; color: #334155; word-break: break-all; }',
      '  </style>',
      '</head>',
      '<body>',
      '  <div class="card">',
      '    <h1>存取遭拒</h1>',
      '    <p>' + safeReason + '</p>',
      '    <p>若您為本學年度新生報到審核或電訪團隊成員，請聯繫註冊組長將您的校內信箱加入「授權名單」。</p>',
      '    <div class="meta">目前登入帳號：<strong>' + safeEmail + '</strong></div>',
      '  </div>',
      '</body>',
      '</html>'
    ].join('\n');

    return HtmlService.createHtmlOutput(deniedHtml)
      .setTitle('存取遭拒｜新生報到管理後台')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  return HtmlService.createHtmlOutputFromFile('Admin')
    .setTitle('115 學年度高一新生報到管理與電訪後台')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

// ==================== 3. 取得看板統計與學生清單 ====================

/**
 * 取得戰情看板統計資料與學生列表
 * @returns {{
 *   user: { name: string, role: string },
 *   stats: { total: number, pendingReview: number, approved: number, needFix: number, notRegistered: number },
 *   students: Array<Object>
 * }}
 */
function getDashboardData() {
  const user = checkAuth();
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_MAIN);
  if (!sheet) {
    throw new Error('找不到「報到主表」工作表。');
  }

  const lastRow = sheet.getLastRow();
  const rows = lastRow >= 2 ? sheet.getRange(2, 1, lastRow - 1, 16).getDisplayValues() : [];

  const stats = {
    total: 0,
    pendingReview: 0,
    approved: 0,
    needFix: 0,
    notRegistered: 0
  };

  const students = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const regId = String(row[COL.REG_ID] || '').trim();
    if (!regId) {
      continue;
    }

    const student = buildStudentObject_(row, user.role);
    students.push(student);

    stats.total++;
    if (student.regStatus !== '已完成') {
      stats.notRegistered++;
    } else if (student.reviewStatus === '審核通過') {
      stats.approved++;
    } else if (student.reviewStatus === '需補件') {
      stats.needFix++;
    } else {
      stats.pendingReview++;
    }
  }

  return {
    user: {
      name: user.name,
      role: user.role
    },
    stats: stats,
    students: students
  };
}

// ==================== 4. 私人 Drive 圖片 Base64 讀取 ====================

/**
 * 讀取私人 Google Drive 檔案並回傳 Base64 DataURL 純字串（Drive 不開共用）
 * 內含「僅電訪」角色封鎖與 IDOR 防護（驗證 fileId 確屬報到主表 J/K 欄）
 * @param {string} fileId
 * @returns {string} "data:image/jpeg;base64,..."
 */
function getPrivateImageBase64(fileId) {
  const user = checkAuth();

  // 嚴格角色隔離：「僅電訪」禁止讀取任何證件或意向書影像
  if (user.role === ROLE_CALL_ONLY) {
    throw new Error('權限不足：「僅電訪」角色不可檢視學生上傳檔案。');
  }

  const cleanFileId = extractFileId_(fileId);
  if (!cleanFileId) {
    throw new Error('無效的檔案 ID。');
  }

  // 防 IDOR：確認 fileId 確實存在於「報到主表」J (9) 或 K (10) 欄
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_MAIN);
  if (!sheet) {
    throw new Error('找不到「報到主表」工作表。');
  }

  const lastRow = sheet.getLastRow();
  let isAuthorizedFile = false;

  if (lastRow >= 2) {
    const fileCols = sheet.getRange(2, COL.INTENT_FILE_ID + 1, lastRow - 1, 2).getDisplayValues();
    for (let i = 0; i < fileCols.length; i++) {
      if (
        extractFileId_(fileCols[i][0]) === cleanFileId ||
        extractFileId_(fileCols[i][1]) === cleanFileId
      ) {
        isAuthorizedFile = true;
        break;
      }
    }
  }

  if (!isAuthorizedFile) {
    throw new Error('存取遭拒：查無此報到檔案紀錄，禁止存取非系統管理範圍之檔案。');
  }

  try {
    const file = DriveApp.getFileById(cleanFileId);
    const blob = file.getBlob();
    const mimeType = blob.getContentType() || 'image/jpeg';
    const base64 = Utilities.base64Encode(blob.getBytes());
    return 'data:' + mimeType + ';base64,' + base64;
  } catch (err) {
    console.error('[AdminAPI getPrivateImageBase64] fileId=' + cleanFileId, err);
    throw new Error('無法讀取雲端圖片檔案，請確認該檔案是否存在或尚未遭刪除。');
  }
}

// ==================== 5. 更新審核與電訪紀錄 ====================

/**
 * 更新學生資料審核狀態、電訪進度與累加備註
 * @param {string} regId 報到編號
 * @param {string} reviewStatus 資料審核狀態（僅電訪角色將忽略此欄不可變更）
 * @param {string} callStatus 電訪進度
 * @param {string} note 本次新增備註（非空時自動加上時間戳與姓名累加於最上方）
 * @returns {{ success: boolean, updatedRow: Object }}
 */
function updateStudentRecord(regId, reviewStatus, callStatus, note) {
  const user = checkAuth();

  const normalizedRegId = normalizeRegId_(regId);
  if (!normalizedRegId) {
    throw new Error('缺少報到編號。');
  }

  const incomingReviewStatus = String(reviewStatus || '').trim();
  const incomingCallStatus = String(callStatus || '').trim();
  const incomingNote = String(note || '').trim();

  if (user.role !== ROLE_CALL_ONLY && incomingReviewStatus !== '') {
    if (ALLOWED_REVIEW_STATUS.indexOf(incomingReviewStatus) === -1) {
      throw new Error('無效的資料審核狀態：' + incomingReviewStatus);
    }
  }

  if (incomingCallStatus !== '') {
    if (ALLOWED_CALL_STATUS.indexOf(incomingCallStatus) === -1) {
      throw new Error('無效的電訪進度狀態：' + incomingCallStatus);
    }
  }

  if (incomingNote.length > 1000) {
    throw new Error('單次備註內容請勿超過 1000 字。');
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch (err) {
    throw new Error('系統忙碌中，請稍候再試。');
  }

  try {
    const ss = getSpreadsheet_();
    const sheet = ss.getSheetByName(SHEET_MAIN);
    if (!sheet) {
      throw new Error('找不到「報到主表」工作表。');
    }

    const found = findStudentRow_(sheet, normalizedRegId);
    if (!found) {
      throw new Error('找不到報到編號：' + normalizedRegId);
    }

    const rowIndex = found.rowIndex;
    const row = found.row.slice();

    // 若角色為「僅電訪」，嚴格禁止變更 reviewStatus
    const currentReviewStatus = String(row[COL.REVIEW_STATUS] || '').trim();
    const nextReviewStatus =
      user.role === ROLE_CALL_ONLY
        ? currentReviewStatus
        : (incomingReviewStatus !== '' ? incomingReviewStatus : currentReviewStatus);

    const currentCallStatus = String(row[COL.CALL_STATUS] || '').trim();
    const nextCallStatus =
      incomingCallStatus !== '' ? incomingCallStatus : currentCallStatus;

    const currentNote = String(row[COL.NOTE] || '').trim();
    let nextNote = currentNote;
    if (incomingNote !== '') {
      const timestamp = Utilities.formatDate(new Date(), TIMEZONE, 'MM/dd HH:mm');
      const formattedEntry = '[' + timestamp + ' ' + user.name + '] ' + incomingNote;
      nextNote = currentNote ? (formattedEntry + '\n' + currentNote) : formattedEntry;
    }

    // 寫回 N(13)、O(14)、P(15) 欄
    sheet
      .getRange(rowIndex, COL.REVIEW_STATUS + 1, 1, 3)
      .setValues([[nextReviewStatus, nextCallStatus, nextNote]]);
    SpreadsheetApp.flush();

    row[COL.REVIEW_STATUS] = nextReviewStatus;
    row[COL.CALL_STATUS] = nextCallStatus;
    row[COL.NOTE] = nextNote;

    return {
      success: true,
      updatedRow: buildStudentObject_(row, user.role)
    };
  } finally {
    lock.releaseLock();
  }
}

// ==================== 6. 一鍵初始化試算表範本 ====================

/**
 * 供註冊組長於 GAS 編輯器手動執行，一鍵建立 3 張工作表、欄位標題與「系統設定」預設鍵值
 * （若工作表已有資料則保留原資料，不覆寫既有紀錄）
 */
function setupSpreadsheetTemplate() {
  const ss = getSpreadsheet_();

  // 初始化後權限防護：若「授權名單」已建立授權人員，僅限「管理員」執行
  const existingAuthSheet = ss.getSheetByName(SHEET_AUTH);
  if (existingAuthSheet && existingAuthSheet.getLastRow() >= 2) {
    const user = checkAuth();
    if (user.role !== ROLE_ADMIN) {
      throw new Error('權限不足：僅限「管理員」角色可執行試算表範本初始化。');
    }
  }

  // 1. 報到主表
  let mainSheet = ss.getSheetByName(SHEET_MAIN);
  if (!mainSheet) {
    mainSheet = ss.insertSheet(SHEET_MAIN);
  }
  if (mainSheet.getLastRow() === 0) {
    const mainHeaders = [[
      '報到編號',
      '身分證號',
      '學生姓名',
      '聯絡電話',
      '英文姓名',
      '電子信箱',
      '預分班群',
      '本土語選修意向',
      '父母語系與國中修習紀錄',
      '意向書 FileID',
      '戶口名簿 FileID',
      '報到狀態',
      '最後更新時間',
      '資料審核狀態',
      '電訪進度',
      '電訪與審核備註'
    ]];
    mainSheet.getRange(1, 1, 1, 16)
      .setValues(mainHeaders)
      .setBackground('#1e3a8a')
      .setFontColor('#ffffff')
      .setFontWeight('bold');
    mainSheet.setFrozenRows(1);

    // A(報到編號)、D(聯絡電話)、M(最後更新時間) 設為純文字，避免開頭 0 消失或格式變動
    mainSheet.getRange('A:A').setNumberFormat('@');
    mainSheet.getRange('D:D').setNumberFormat('@');
    mainSheet.getRange('M:M').setNumberFormat('@');
    mainSheet.getRange('P:P').setWrap(true);

    // N(資料審核狀態) 與 O(電訪進度) 設定下拉驗證
    const reviewRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(ALLOWED_REVIEW_STATUS, true)
      .setAllowInvalid(true)
      .build();
    const callRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(ALLOWED_CALL_STATUS, true)
      .setAllowInvalid(true)
      .build();
    mainSheet.getRange('N2:N1000').setDataValidation(reviewRule);
    mainSheet.getRange('O2:O1000').setDataValidation(callRule);
  }

  // 2. 授權名單
  let authSheet = ss.getSheetByName(SHEET_AUTH);
  if (!authSheet) {
    authSheet = ss.insertSheet(SHEET_AUTH);
  }
  if (authSheet.getLastRow() === 0) {
    authSheet.getRange(1, 1, 1, 3)
      .setValues([['校內 Email', '稱呼', '角色']])
      .setBackground('#0f766e')
      .setFontColor('#ffffff')
      .setFontWeight('bold');
    authSheet.setFrozenRows(1);

    const ownerEmail = String(Session.getActiveUser().getEmail() || '').trim() || 'registrar@school.edu.tw';
    authSheet.getRange(2, 1, 1, 3).setValues([[ownerEmail, '註冊組長', ROLE_ADMIN]]);

    const roleRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(ALLOWED_ROLES, true)
      .setAllowInvalid(false)
      .build();
    authSheet.getRange('C2:C100').setDataValidation(roleRule);
  }

  // 3. 系統設定
  let settingsSheet = ss.getSheetByName(SHEET_SETTINGS);
  if (!settingsSheet) {
    settingsSheet = ss.insertSheet(SHEET_SETTINGS);
  }
  if (settingsSheet.getLastRow() === 0) {
    settingsSheet.getRange(1, 1, 1, 3)
      .setValues([['設定鍵', '設定值', '說明']])
      .setBackground('#334155')
      .setFontColor('#ffffff')
      .setFontWeight('bold');
    settingsSheet.setFrozenRows(1);

    const defaultSettings = [
      ['START_TIME', '2026/07/10 08:00:00', '開放報到開始時間（YYYY/MM/DD HH:mm:ss，台灣時間）'],
      ['END_TIME', '2026/07/12 17:00:00', '開放報到結束時間（YYYY/MM/DD HH:mm:ss，台灣時間）'],
      ['FOLDER_ID_INTENT', '', '意向書私人 Google Drive 資料夾 ID（網址 folders/ 後方字串）'],
      ['FOLDER_ID_HOUSEHOLD', '', '戶口名簿私人 Google Drive 資料夾 ID（網址 folders/ 後方字串）'],
      ['WATERMARK_TEXT', '僅供中港高中 115 學年度新生報到查驗使用', '戶口名簿上傳時自動壓印之斜角浮水印文字']
    ];
    // 須先套用純文字格式再寫入值，避免 START_TIME / END_TIME 被試算表轉為日期序號
    settingsSheet.getRange('B2:B6').setNumberFormat('@');
    settingsSheet.getRange(2, 1, defaultSettings.length, 3).setValues(defaultSettings);
  }

  SpreadsheetApp.flush();
  Logger.log('試算表初始化完成：已建立「報到主表」、「授權名單」、「系統設定」。');
}

// ==================== 內部輔助函式 ====================

/**
 * 取得目標試算表物件（SPREADSHEET_ID 留空時自動取綁定試算表）
 * @returns {GoogleAppsScript.Spreadsheet.Spreadsheet}
 */
function getSpreadsheet_() {
  const id = String(SPREADSHEET_ID || '').trim();
  if (id !== '') {
    return SpreadsheetApp.openById(id);
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('找不到試算表：請於 AdminAPI.gs 頂部設定 SPREADSHEET_ID。');
  }
  return active;
}

/**
 * 將報到主表單列資料轉換為前端契約物件（不含身分證號，並套用角色隔離）
 * @param {Array<string>} row
 * @param {string} role
 * @returns {Object}
 */
function buildStudentObject_(row, role) {
  const isCallOnly = role === ROLE_CALL_ONLY;
  const regStatus = String(row[COL.REG_STATUS] || '').trim();
  const rawReviewStatus = String(row[COL.REVIEW_STATUS] || '').trim();
  const reviewStatus = regStatus === '已完成' ? (rawReviewStatus || '待審核') : rawReviewStatus;
  const callStatus = String(row[COL.CALL_STATUS] || '').trim() || '未聯繫';

  return {
    regId: String(row[COL.REG_ID] || '').trim(),
    name: String(row[COL.NAME] || '').trim(),
    phone: String(row[COL.PHONE] || '').trim(),
    englishName: String(row[COL.ENGLISH_NAME] || '').trim(),
    email: String(row[COL.EMAIL] || '').trim(),
    group: String(row[COL.GROUP] || '').trim(),
    lang: String(row[COL.LANG] || '').trim(),
    familyLang: String(row[COL.FAMILY_LANG] || '').trim(),
    intentFileId: isCallOnly ? '' : extractFileId_(row[COL.INTENT_FILE_ID]),
    householdFileId: isCallOnly ? '' : extractFileId_(row[COL.HOUSEHOLD_FILE_ID]),
    regStatus: regStatus,
    lastUpdated: String(row[COL.LAST_UPDATED] || '').trim(),
    reviewStatus: reviewStatus,
    callStatus: callStatus,
    note: String(row[COL.NOTE] || '').trim()
  };
}

/**
 * 依報到編號搜尋學生所在列（回傳 1-based 列號與該列 16 欄資料）
 * @param {GoogleAppsScript.Spreadsheet.Sheet} sheet
 * @param {string} normalizedRegId
 * @returns {{ rowIndex: number, row: Array<string> } | null}
 */
function findStudentRow_(sheet, normalizedRegId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return null;
  }
  const values = sheet.getRange(2, 1, lastRow - 1, 16).getDisplayValues();
  for (let i = 0; i < values.length; i++) {
    if (normalizeRegId_(values[i][COL.REG_ID]) === normalizedRegId) {
      return {
        rowIndex: i + 2,
        row: values[i]
      };
    }
  }
  return null;
}

/**
 * 從純 FileID 或 Google Drive 分享網址擷取純檔案 ID
 * @param {string} val
 * @returns {string}
 */
function extractFileId_(val) {
  const str = String(val || '').trim();
  if (!str) {
    return '';
  }
  const byPath = str.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (byPath) {
    return byPath[1];
  }
  const byQuery = str.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (byQuery) {
    return byQuery[1];
  }
  if (/^[a-zA-Z0-9_-]+$/.test(str)) {
    return str;
  }
  return '';
}

/**
 * 正規化報到編號（去空白、轉大寫）
 * @param {string} val
 * @returns {string}
 */
function normalizeRegId_(val) {
  return String(val || '').replace(/\s+/g, '').toUpperCase();
}

/**
 * HTML 特殊字元跳脫，防止 XSS
 * @param {string} str
 * @returns {string}
 */
function escapeHtml_(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
