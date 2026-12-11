/**
 * ============================================================================
 * 115 學年度高一新生網路報到系統 — 會議展示專用後端 API (AdminDemoAPI.gs)
 * ============================================================================
 * 用途與安全隔離：
 *   - 專供外校研習／會議現場體驗使用，與正式校務系統完全實體隔離。
 *   - 部署設定（獨立 GAS Web App 專案）：
 *       * 類型：網頁應用程式 (Web App)
 *       * 執行身分：我（講師研習專用帳號）
 *       * 誰可以存取：所有人（由現場研習通行碼 DEMO_PASSCODE 控管）
 *   - ⚠️ 嚴禁填入正式校務試算表 ID！僅可連接研習專用假資料試算表。
 *
 * 資安與權限控管：
 *   1. 所有資料存取函式開頭皆驗證研習通行碼（去空白轉大寫、常數時間比對）
 *      與合法體驗角色（管理員 / 審核與電訪 / 僅電訪）。
 *   2. RBAC 角色隔離：「僅電訪」角色隱藏 intentFileId 與 householdFileId、
 *      封鎖 getDemoPrivateImageBase64()、且禁止異動 reviewStatus。
 *   3. 防 IDOR：getDemoPrivateImageBase64() 嚴格驗證 fileId 確屬「報到主表」J/K 欄。
 *   4. 私人 Drive 不開共用，由後端讀取後轉為 Base64 DataURL 純字串回傳。
 *   5. updateDemoStudentRecord() 使用 LockService(15000) 防併發覆寫與公式注入防護。
 * ============================================================================
 */

// ==================== 基本設定 ====================
// 留空時自動取得綁定試算表 SpreadsheetApp.getActiveSpreadsheet()；
// 若採獨立 GAS 專案部署，請填入【研習專用假資料】試算表 ID（切勿填入正式校務試算表）。
const SPREADSHEET_ID = '';

// 研習現場通行碼（比對時自動去空白轉大寫，可依場次自行修改）
const DEMO_PASSCODE = '115CGSH';

const SHEET_MAIN = '報到主表';
const SHEET_AUTH = '授權名單';
const SHEET_SETTINGS = '系統設定';
const TIMEZONE = 'Asia/Taipei';

// 合法體驗角色
const ROLE_ADMIN = '管理員';
const ROLE_REVIEW_CALL = '審核與電訪';
const ROLE_CALL_ONLY = '僅電訪';
const ALLOWED_ROLES = [ROLE_ADMIN, ROLE_REVIEW_CALL, ROLE_CALL_ONLY];

// 允許之審核與電訪狀態
const ALLOWED_REVIEW_STATUS = ['待審核', '審核通過', '需補件'];
const ALLOWED_CALL_STATUS = ['未聯繫', '無人接聽', '已通知待補', '確定放棄'];

// 報到主表 0-based 欄位索引（與正式版完全一致，嚴格鎖定 A~P 欄）
const COL = {
  REG_ID: 0,             // A: 報到編號
  ID_NUMBER: 1,          // B: 身分證號（不回傳前端）
  NAME: 2,               // C: 學生姓名(全名)
  PHONE: 3,              // D: 聯絡電話
  ENGLISH_NAME: 4,       // E: 英文姓名
  EMAIL: 5,              // F: 電子信箱
  GROUP: 6,              // G: 預分班群
  LANG: 7,               // H: 本土語選修意向
  FAMILY_LANG: 8,        // I: 父母語系與國中修習紀錄
  INTENT_FILE_ID: 9,     // J: 意向書 FileID
  HOUSEHOLD_FILE_ID: 10, // K: 戶口名簿 FileID
  REG_STATUS: 11,        // L: 報到狀態
  LAST_UPDATED: 12,      // M: 最後更新時間
  REVIEW_STATUS: 13,     // N: 資料審核狀態（待審核/審核通過/需補件）
  CALL_STATUS: 14,       // O: 電訪進度（未聯繫/無人接聽/已通知待補/確定放棄）
  NOTE: 15               // P: 電訪與審核備註
};

// ==================== 1. Web App 進入點 ====================

/**
 * 會議體驗後台進入點：直接回傳 AdminDemo.html（進入後由通行碼門檻驗證）
 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('AdminDemo')
    .setTitle('115 新生報到管理後台（會議體驗沙盒）')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

// ==================== 2. 驗證研習通行碼與角色 ====================

/**
 * 驗證現場研習通行碼與體驗角色
 * @param {string} passcode 研習通行碼
 * @param {string} role 體驗角色（管理員 / 審核與電訪 / 僅電訪）
 * @param {string} operatorName 體驗者稱呼
 * @returns {{ ok: boolean, user: { name: string, role: string } }}
 */
function verifyDemoPasscode(passcode, role, operatorName) {
  const auth = validateDemoAccess_(passcode, role);
  const safeName = normalizeOperatorName_(operatorName);
  return {
    ok: true,
    user: {
      name: safeName,
      role: auth.role
    }
  };
}

// ==================== 3. 取得展示看板統計與學生清單 ====================

/**
 * 取得戰情看板統計與全部學生清單
 * @param {string} passcode 研習通行碼
 * @param {string} role 體驗角色
 * @returns {{
 *   user: { role: string },
 *   stats: { total: number, pendingReview: number, approved: number, needFix: number, notRegistered: number },
 *   students: Array<Object>
 * }}
 */
function getDemoDashboardData(passcode, role) {
  const auth = validateDemoAccess_(passcode, role);
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_MAIN);
  if (!sheet) {
    throw new Error('找不到「報到主表」工作表，請先執行 setupDemoSpreadsheet() 初始化。');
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

    const student = buildStudentObject_(row, auth.role);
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
      role: auth.role
    },
    stats: stats,
    students: students
  };
}

// ==================== 4. 私人 Drive 圖片 Base64 讀取 ====================

/**
 * 讀取私人 Google Drive 圖片並回傳純 Base64 DataURL 字串（Drive 不開共用）
 * 內含通行碼驗證、「僅電訪」封鎖與 IDOR 防護（驗證 fileId 確屬報到主表 J/K 欄）
 * @param {string} passcode 研習通行碼
 * @param {string} role 體驗角色
 * @param {string} fileId Google Drive File ID
 * @returns {string} "data:<mime>;base64,..."
 */
function getDemoPrivateImageBase64(passcode, role, fileId) {
  const auth = validateDemoAccess_(passcode, role);

  // 嚴格角色隔離：「僅電訪」禁止檢視任何證件與意向書圖片
  if (auth.role === ROLE_CALL_ONLY) {
    throw new Error('權限不足：「僅電訪」角色不可檢視學生上傳之證件與意向書影像。');
  }

  const cleanFileId = extractFileId_(fileId);
  if (!cleanFileId) {
    throw new Error('無效的檔案 ID。');
  }

  // 防 IDOR：確認 fileId 確屬「報到主表」J (9) 或 K (10) 欄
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
    console.error('[AdminDemoAPI getDemoPrivateImageBase64] fileId=' + cleanFileId, err);
    throw new Error('無法讀取雲端圖片檔案，請確認該檔案是否存在或尚未遭刪除。');
  }
}

// ==================== 5. 更新審核與電訪紀錄 ====================

/**
 * 更新學生資料審核狀態、電訪進度與累加備註
 * @param {string} passcode 研習通行碼
 * @param {string} role 體驗角色
 * @param {string} operatorName 體驗者稱呼
 * @param {string} regId 報到編號
 * @param {string} reviewStatus 資料審核狀態（僅電訪不可異動；空字串則保留原值）
 * @param {string} callStatus 電訪進度（空字串則保留原值）
 * @param {string} note 本次新增備註（非空時累加於 P 欄最上方）
 * @returns {{ success: boolean, updatedRow: Object }}
 */
function updateDemoStudentRecord(passcode, role, operatorName, regId, reviewStatus, callStatus, note) {
  const auth = validateDemoAccess_(passcode, role);
  const safeOperatorName = normalizeOperatorName_(operatorName);

  const normalizedRegId = normalizeRegId_(regId);
  if (!normalizedRegId) {
    throw new Error('缺少報到編號。');
  }

  const incomingReviewStatus = String(reviewStatus || '').trim();
  const incomingCallStatus = String(callStatus || '').trim();
  const incomingNote = String(note || '').replace(/\r?\n+/g, ' ').trim();

  if (auth.role !== ROLE_CALL_ONLY && incomingReviewStatus !== '') {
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

    // 若角色為「僅電訪」，嚴格禁止異動 reviewStatus；若傳入空字串亦保留原值
    const currentReviewStatus = String(row[COL.REVIEW_STATUS] || '').trim();
    const nextReviewStatus =
      auth.role === ROLE_CALL_ONLY
        ? currentReviewStatus
        : (incomingReviewStatus !== '' ? incomingReviewStatus : currentReviewStatus);

    const currentCallStatus = String(row[COL.CALL_STATUS] || '').trim();
    const nextCallStatus =
      incomingCallStatus !== '' ? incomingCallStatus : currentCallStatus;

    const currentNote = String(row[COL.NOTE] || '').trim();
    let nextNote = currentNote;
    if (incomingNote !== '') {
      const timestamp = Utilities.formatDate(new Date(), TIMEZONE, 'MM/dd HH:mm');
      const formattedEntry = '[' + timestamp + ' ' + safeOperatorName + '] ' + incomingNote;
      nextNote = currentNote ? (formattedEntry + '\n' + currentNote) : formattedEntry;
    }

    const safeReviewCell = guardFormulaInjection_(nextReviewStatus);
    const safeCallCell = guardFormulaInjection_(nextCallStatus);
    const safeNoteCell = guardFormulaInjection_(nextNote);

    // 寫回 N(13)、O(14)、P(15) 欄
    sheet
      .getRange(rowIndex, COL.REVIEW_STATUS + 1, 1, 3)
      .setValues([[safeReviewCell, safeCallCell, safeNoteCell]]);
    SpreadsheetApp.flush();

    row[COL.REVIEW_STATUS] = nextReviewStatus;
    row[COL.CALL_STATUS] = nextCallStatus;
    row[COL.NOTE] = nextNote;

    return {
      success: true,
      updatedRow: buildStudentObject_(row, auth.role)
    };
  } finally {
    lock.releaseLock();
  }
}

// ==================== 6. 一鍵初始化研習展示試算表 ====================

/**
 * 供講師於 GAS 編輯器手動執行，一鍵於空白試算表建立：
 *   1. 「報到主表」（16 欄標題＋預填 D01～D60 共 60 組純虛構展示帳號）
 *   2. 「授權名單」（示範範本結構）
 *   3. 「系統設定」（START_TIME 設為當年年初、END_TIME 設為當年年底，方便隨時體驗）
 * （所有純文字欄位皆先套用 '@' 格式再寫入值；既有資料列不覆寫）
 */
function setupDemoSpreadsheet() {
  const ss = getSpreadsheet_();

  // 1. 報到主表
  let mainSheet = ss.getSheetByName(SHEET_MAIN);
  if (!mainSheet) {
    mainSheet = ss.insertSheet(SHEET_MAIN);
  }
  if (mainSheet.getLastRow() === 0) {
    // 先設定純文字欄位格式，再寫入標題與展示資料
    mainSheet.getRange('A:A').setNumberFormat('@');
    mainSheet.getRange('B:B').setNumberFormat('@');
    mainSheet.getRange('D:D').setNumberFormat('@');
    mainSheet.getRange('M:M').setNumberFormat('@');
    mainSheet.getRange('P:P').setWrap(true);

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

  // 若報到主表尚無學生資料列（<= 1 列），自動預填 D01～D60 展示帳號
  if (mainSheet.getLastRow() <= 1) {
    const demoRows = [];
    for (let i = 1; i <= 60; i++) {
      const num2 = i < 10 ? '0' + i : String(i);
      const num3 = i < 10 ? '00' + i : (i < 100 ? '0' + i : String(i));
      demoRows.push([
        'D' + num2,
        'A123456789',
        '展示生' + num2,
        '0900-000-' + num3,
        '', '', '', '', '', '', '', '', '', '', '', ''
      ]);
    }
    mainSheet.getRange(2, 1, demoRows.length, 4).setNumberFormat('@');
    mainSheet.getRange(2, 1, demoRows.length, 16).setValues(demoRows);
  }

  // 2. 授權名單（保留與正式版一致之工作表結構供展示說明）
  let authSheet = ss.getSheetByName(SHEET_AUTH);
  if (!authSheet) {
    authSheet = ss.insertSheet(SHEET_AUTH);
  }
  if (authSheet.getLastRow() === 0) {
    authSheet.getRange('A:C').setNumberFormat('@');
    authSheet.getRange(1, 1, 1, 3)
      .setValues([['校內 Email', '稱呼', '角色']])
      .setBackground('#0f766e')
      .setFontColor('#ffffff')
      .setFontWeight('bold');
    authSheet.setFrozenRows(1);

    const ownerEmail = String(Session.getActiveUser().getEmail() || '').trim() || 'presenter@school.edu.tw';
    authSheet.getRange(2, 1, 1, 3).setValues([[ownerEmail, '研習講師', ROLE_ADMIN]]);

    const roleRule = SpreadsheetApp.newDataValidation()
      .requireValueInList(ALLOWED_ROLES, true)
      .setAllowInvalid(false)
      .build();
    authSheet.getRange('C2:C100').setDataValidation(roleRule);
  }

  // 3. 系統設定（START_TIME 設為當年年初、END_TIME 設為當年年底，方便隨時體驗）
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

    const currentYear = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy');
    const defaultSettings = [
      ['START_TIME', currentYear + '/01/01 00:00:00', '開放報到開始時間（研習展示預設當年年初，台灣時間）'],
      ['END_TIME', currentYear + '/12/31 23:59:59', '開放報到結束時間（研習展示預設當年年底，台灣時間）'],
      ['FOLDER_ID_INTENT', '', '研習專用意向書私人 Google Drive 資料夾 ID（網址 folders/ 後方字串）'],
      ['FOLDER_ID_HOUSEHOLD', '', '研習專用戶口名簿私人 Google Drive 資料夾 ID（網址 folders/ 後方字串）'],
      ['WATERMARK_TEXT', '僅供會議研習展示測試使用（非正式報到資料）', '戶口名簿上傳時自動壓印之斜角浮水印文字']
    ];

    // 須先套用純文字格式再寫入值，避免 START_TIME / END_TIME 被試算表轉為日期序號
    settingsSheet.getRange('B2:B6').setNumberFormat('@');
    settingsSheet.getRange(2, 1, defaultSettings.length, 3).setValues(defaultSettings);
  }

  SpreadsheetApp.flush();
  Logger.log('研習展示試算表初始化完成：已建立「報到主表（含 D01～D60）」、「授權名單」、「系統設定」。');
}

// ==================== 內部驗證與輔助函式 ====================

/**
 * 驗證研習通行碼（自動去空白轉大寫）與合法角色
 * @param {string} passcode
 * @param {string} role
 * @returns {{ role: string }}
 */
function validateDemoAccess_(passcode, role) {
  const inputPass = String(passcode || '').replace(/\s+/g, '').toUpperCase();
  const expectedPass = String(DEMO_PASSCODE || '').replace(/\s+/g, '').toUpperCase();

  if (!expectedPass) {
    throw new Error('系統設定錯誤：尚未設定研習通行碼 DEMO_PASSCODE。');
  }
  if (!inputPass || !constantTimeEquals_(inputPass, expectedPass)) {
    throw new Error('研習通行碼錯誤，請向現場講師確認通行碼後重試。');
  }

  const normalizedRole = String(role || '').trim();
  if (ALLOWED_ROLES.indexOf(normalizedRole) === -1) {
    throw new Error('無效的體驗角色，請選擇「管理員」、「審核與電訪」或「僅電訪」。');
  }

  return { role: normalizedRole };
}

/**
 * 常數時間字串比對，降低時序側通道資訊洩漏
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEquals_(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  let diff = strA.length ^ strB.length;
  const maxLen = Math.max(strA.length, strB.length);
  for (let i = 0; i < maxLen; i++) {
    const codeA = i < strA.length ? strA.charCodeAt(i) : 0;
    const codeB = i < strB.length ? strB.charCodeAt(i) : 0;
    diff |= codeA ^ codeB;
  }
  return diff === 0;
}

/**
 * 正規化體驗者稱呼（清除換行與括號字元，空值預設為「研習體驗者」）
 * @param {string} operatorName
 * @returns {string}
 */
function normalizeOperatorName_(operatorName) {
  const cleaned = String(operatorName || '')
    .replace(/[\r\n\t\[\]]+/g, ' ')
    .trim()
    .slice(0, 30);
  return cleaned || '研習體驗者';
}

/**
 * 試算表公式注入防護（若以 = + - @ \t \r 開頭則前置單引號強制純文字）
 * @param {string} val
 * @returns {string}
 */
function guardFormulaInjection_(val) {
  const str = String(val == null ? '' : val);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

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
    throw new Error('找不到試算表：請於 AdminDemoAPI.gs 頂部設定研習專用 SPREADSHEET_ID。');
  }
  return active;
}

/**
 * 將報到主表單列資料轉換為前端契約 15 欄物件（不含身分證號，並套用角色隔離）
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
