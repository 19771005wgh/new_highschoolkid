/**
 * ============================================================================
 * 115 學年度高一新生網路報到系統 — 學生端後端 API (StudentAPI.gs)
 * ============================================================================
 * 部署設定：
 *   - 類型：網頁應用程式 (Web App)
 *   - 執行身分：我 (擁有試算表與私人 Drive 資料夾權限之註冊組長帳號)
 *   - 誰可以存取：所有人 (家長與新生免登入 Google 帳號)
 *
 * 安全設計：
 *   1. CacheService 防暴力破解：同一 regId 驗證錯誤達 5 次，鎖定 15 分鐘 (900 秒)
 *   2. submit 二次驗證 regId + idNumber、檢查開放報到期間 (Asia/Taipei)、
 *      驗證選項白名單、已「審核通過」則鎖定拒絕修改
 *   3. LockService.getScriptLock().waitLock(15000) 排隊寫入防撞車
 *   4. 嚴格個資隔離：絕不回傳完整姓名、身分證號、聯絡電話、原始 FileID 或內部電訪紀錄；
 *      姓名一律隱碼 (如 林O明)；note 僅於「需補件」時回傳第一行去識別化補件提醒
 *   5. 檔案強制命名為 ${regId}_${fullName}_意向書.jpg / ${regId}_${fullName}_戶口名簿.jpg，
 *      新檔建立成功後再將舊檔移至垃圾桶，避免遺失
 * ============================================================================
 */

// ==================== 基本設定 ====================
// 獨立專案請填入 Google 試算表 ID（網址 /d/ 與 /edit 之間的字串）
// 若為試算表綁定腳本，留空將自動呼叫 SpreadsheetApp.getActiveSpreadsheet()
const SPREADSHEET_ID = '';

const SHEET_MAIN = '報到主表';
const SHEET_SETTINGS = '系統設定';
const TIMEZONE = 'Asia/Taipei';

// 防暴力破解參數
const MAX_LOGIN_ATTEMPTS = 5;
const LOCK_DURATION_SECONDS = 900; // 15 分鐘

// 鎖定等待時間 (毫秒)
const SCRIPT_LOCK_TIMEOUT_MS = 15000;

// 圖片上傳安全上限（Base64 解碼後位元組數；前端壓縮至 500KB 內，後端留餘裕至 2MB）
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

// 預設浮水印文字（當系統設定未填寫 WATERMARK_TEXT 時採用）
const DEFAULT_WATERMARK_TEXT = '僅供中港高中 115 學年度新生報到查驗使用';

// 選項白名單（與前端嚴格鎖定一致）
const ALLOWED_GROUPS = [
  '理工農醫',
  '文史法商-財經商管',
  '文史法商-文史法哲'
];

const ALLOWED_LANGS = [
  '閩南語',
  '客家語',
  '臺灣手語',
  '原住民族語',
  '閩東語'
];

// 報到主表欄位索引（0-based，嚴格鎖定 A~P 欄）
const COL = {
  REG_ID: 0,           // A(0): 報到編號
  ID_NUMBER: 1,        // B(1): 身分證號（絕不回傳前端）
  FULL_NAME: 2,        // C(2): 學生姓名（僅回傳隱碼如 林O明）
  PHONE: 3,            // D(3): 聯絡電話（絕不回傳前端）
  ENGLISH_NAME: 4,     // E(4): 英文姓名
  EMAIL: 5,            // F(5): 電子信箱
  GROUP: 6,            // G(6): 預分班群
  LANG: 7,             // H(7): 本土語選修意向
  FAMILY_LANG: 8,      // I(8): 父母語系與國中修習紀錄
  INTENT_FILE_ID: 9,   // J(9): 意向書 FileID
  HOUSEHOLD_FILE_ID: 10, // K(10): 戶口名簿 FileID
  REG_STATUS: 11,      // L(11): 報到狀態（空白 / 已完成）
  LAST_UPDATED: 12,    // M(12): 最後更新時間（yyyy/MM/dd HH:mm:ss）
  REVIEW_STATUS: 13,   // N(13): 資料審核狀態（待審核 / 審核通過 / 需補件）
  CALL_STATUS: 14,     // O(14): 電訪進度（絕不回傳前端）
  NOTE: 15             // P(15): 電訪與審核備註（僅「需補件」時回傳第一行補件提醒）
};

const MAIN_SHEET_COL_COUNT = 16;

// ==================== HTTP 進入點 ====================

/**
 * GET 健康檢查端點（不回傳任何個資）
 */
function doGet() {
  return jsonResponse_({
    success: true,
    service: '115 學年度高一新生網路報到系統 — 學生端 API',
    timestamp: formatTaipeiTimestamp_(new Date())
  });
}

/**
 * POST 主路由（前端以 text/plain;charset=utf-8 傳送 JSON 以避開 CORS 預檢）
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({
        success: false,
        message: '請求內容為空，請重新整理頁面後再試。'
      });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({
        success: false,
        message: '請求資料格式錯誤，請重新整理頁面後再試。'
      });
    }

    if (!payload || typeof payload !== 'object') {
      return jsonResponse_({
        success: false,
        message: '無效的請求格式。'
      });
    }

    const action = String(payload.action || '').trim();
    if (action === 'login') {
      return jsonResponse_(handleLogin_(payload));
    }
    if (action === 'submit') {
      return jsonResponse_(handleSubmit_(payload));
    }

    return jsonResponse_({
      success: false,
      message: '不支援的操作指令。'
    });
  } catch (err) {
    console.error('[StudentAPI doPost Error]', err);
    return jsonResponse_({
      success: false,
      message: '系統暫時忙碌或發生異常，請稍後再試；若持續發生請聯繫註冊組。'
    });
  }
}

// ==================== 核心業務邏輯 ====================

/**
 * 處理學生登入驗證
 * Request: { action: "login", regId: "B007", idNumber: "B223456789" }
 */
function handleLogin_(payload) {
  const regId = normalizeInput_(payload.regId);
  const idNumber = normalizeInput_(payload.idNumber);

  if (!regId || !idNumber) {
    return {
      success: false,
      message: '請完整輸入「報到編號」與「身分證號」。'
    };
  }

  // 1. 檢查防暴力破解鎖定狀態
  const lockState = checkRateLimitLock_(regId);
  if (lockState.locked) {
    return {
      success: false,
      message: `此報到編號因驗證錯誤次數過多已鎖定（約剩餘 ${lockState.remainMinutes} 分鐘），請稍後再試或聯繫註冊組。`
    };
  }

  // 2. 讀取試算表並驗證身分
  const ss = getSpreadsheet_();
  const sheet = ss.getSheetByName(SHEET_MAIN);
  if (!sheet) {
    throw new Error(`找不到「${SHEET_MAIN}」工作表`);
  }

  const found = findStudentRow_(sheet, regId);
  if (!found || !secureEqual_(normalizeInput_(found.row[COL.ID_NUMBER]), idNumber)) {
    const failInfo = recordLoginFailure_(regId);
    if (failInfo.locked) {
      return {
        success: false,
        message: '報到編號或身分證號錯誤次數已達 5 次上限，為保護個資已鎖定此編號 15 分鐘，請稍後再試或聯繫註冊組。'
      };
    }
    return {
      success: false,
      message: `報到編號或身分證號錯誤，請確認後再試（尚餘 ${failInfo.remaining} 次嘗試機會）。`
    };
  }

  // 3. 驗證通過，清除失敗次數紀錄
  clearLoginFailure_(regId);

  // 4. 讀取系統設定並組裝安全回傳資料（絕不含完整姓名、身分證號、電話、原始 FileID）
  const settings = getSystemSettings_(ss);
  const row = found.row;
  const reviewStatus = String(row[COL.REVIEW_STATUS] || '').trim();

  return {
    success: true,
    data: {
      maskedName: maskName_(String(row[COL.FULL_NAME] || '').trim()),
      englishName: String(row[COL.ENGLISH_NAME] || '').trim(),
      email: String(row[COL.EMAIL] || '').trim(),
      group: String(row[COL.GROUP] || '').trim(),
      lang: String(row[COL.LANG] || '').trim(),
      familyLang: String(row[COL.FAMILY_LANG] || '').trim(),
      hasIntentFile: Boolean(extractFileId_(row[COL.INTENT_FILE_ID])),
      hasHouseholdFile: Boolean(extractFileId_(row[COL.HOUSEHOLD_FILE_ID])),
      reviewStatus: reviewStatus,
      note: buildSafeFixNote_(reviewStatus, row[COL.NOTE]),
      watermarkText: settings.watermarkText
    }
  };
}

/**
 * 處理學生送出報到資料與照片
 * Request: {
 *   action: "submit",
 *   regId: "...",
 *   idNumber: "...",
 *   formData: { englishName, email, group, lang, familyLang },
 *   files: { intentBase64, householdBase64 }
 * }
 */
function handleSubmit_(payload) {
  const regId = normalizeInput_(payload.regId);
  const idNumber = normalizeInput_(payload.idNumber);

  if (!regId || !idNumber) {
    return {
      success: false,
      message: '身分驗證資訊不完整，請重新登入後再試。'
    };
  }

  // 1. 檢查防暴力破解鎖定
  const lockState = checkRateLimitLock_(regId);
  if (lockState.locked) {
    return {
      success: false,
      message: `此報到編號已暫時鎖定（約剩餘 ${lockState.remainMinutes} 分鐘），請稍後再試或聯繫註冊組。`
    };
  }

  // 2. 驗證表單欄位與選項白名單
  const formData = (payload.formData && typeof payload.formData === 'object') ? payload.formData : {};
  const files = (payload.files && typeof payload.files === 'object') ? payload.files : {};

  const englishName = String(formData.englishName || '').trim();
  const email = String(formData.email || '').trim();
  const group = String(formData.group || '').trim();
  const lang = String(formData.lang || '').trim();
  const familyLang = String(formData.familyLang || '').trim();

  if (!englishName || englishName.length > 100) {
    return {
      success: false,
      message: '請填寫正確的「英文姓名」（100 字以內）。'
    };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 120) {
    return {
      success: false,
      message: '請填寫有效的「電子信箱」格式。'
    };
  }
  if (ALLOWED_GROUPS.indexOf(group) === -1) {
    return {
      success: false,
      message: '請選擇有效的「預分班群」選項。'
    };
  }
  if (ALLOWED_LANGS.indexOf(lang) === -1) {
    return {
      success: false,
      message: '請選擇有效的「本土語選修意向」選項。'
    };
  }
  if (familyLang.length > 500) {
    return {
      success: false,
      message: '「父母語系與國中修習紀錄」請控制在 500 字以內。'
    };
  }

  // 3. 讀取系統設定並檢查開放報到時間（Asia/Taipei）
  const ss = getSpreadsheet_();
  const settings = getSystemSettings_(ss);
  const periodCheck = checkRegistrationPeriod_(settings);
  if (!periodCheck.isOpen) {
    return {
      success: false,
      message: periodCheck.message
    };
  }

  if (!settings.folderIdIntent || !settings.folderIdHousehold) {
    throw new Error('系統設定缺少 FOLDER_ID_INTENT 或 FOLDER_ID_HOUSEHOLD');
  }

  // 4. 在取得 Lock 前預先解碼並驗證 JPEG Base64（縮短排隊鎖定時間）
  const intentBase64 = String(files.intentBase64 || '').trim();
  const householdBase64 = String(files.householdBase64 || '').trim();

  let intentBlob = null;
  let householdBlob = null;
  try {
    if (intentBase64) {
      intentBlob = decodeAndValidateJpeg_(intentBase64, '意向書');
    }
    if (householdBase64) {
      householdBlob = decodeAndValidateJpeg_(householdBase64, '戶口名簿');
    }
  } catch (imgErr) {
    return {
      success: false,
      message: imgErr.message
    };
  }

  // 5. 使用 LockService.getScriptLock().waitLock(15000) 排隊寫入防撞車
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(SCRIPT_LOCK_TIMEOUT_MS);
  } catch (lockErr) {
    return {
      success: false,
      message: '目前同時報到人數較多，請等待數秒後再重新點擊送出。'
    };
  }

  try {
    const sheet = ss.getSheetByName(SHEET_MAIN);
    if (!sheet) {
      throw new Error(`找不到「${SHEET_MAIN}」工作表`);
    }

    // 6. 二次驗證 regId + idNumber
    const found = findStudentRow_(sheet, regId);
    if (!found || !secureEqual_(normalizeInput_(found.row[COL.ID_NUMBER]), idNumber)) {
      const failInfo = recordLoginFailure_(regId);
      if (failInfo.locked) {
        return {
          success: false,
          message: '身分驗證失敗次數過多，此報到編號已鎖定 15 分鐘，請稍後再試。'
        };
      }
      return {
        success: false,
        message: '身分驗證失敗，請重新登入後再試。'
      };
    }

    clearLoginFailure_(regId);

    const row = found.row;
    const rowIndex = found.rowIndex; // 1-based
    const fullName = String(row[COL.FULL_NAME] || '').trim();
    const currentReviewStatus = String(row[COL.REVIEW_STATUS] || '').trim();

    // 7. 若已為「審核通過」，嚴格拒絕修改
    if (currentReviewStatus === '審核通過') {
      return {
        success: false,
        message: '您的報到資料已經註冊組「審核通過」，系統已鎖定無法修改。如有異動需求請聯繫註冊組。'
      };
    }

    // 8. 檢查必要檔案（首次報到兩張皆必填；補件/修改時未重傳者沿用舊 FileID）
    const oldIntentFileId = extractFileId_(row[COL.INTENT_FILE_ID]);
    const oldHouseholdFileId = extractFileId_(row[COL.HOUSEHOLD_FILE_ID]);

    if (!intentBlob && !oldIntentFileId) {
      return {
        success: false,
        message: '請上傳「紙本手寫意向書」照片。'
      };
    }
    if (!householdBlob && !oldHouseholdFileId) {
      return {
        success: false,
        message: '請上傳「戶口名簿」照片。'
      };
    }

    // 9. 上傳新檔（強制命名 ${regId}_${fullName}_意向書.jpg / 戶口名簿.jpg），成功後再將舊檔移至垃圾桶
    const safeFullName = sanitizeFileName_(fullName);
    let finalIntentFileId = oldIntentFileId;
    let finalHouseholdFileId = oldHouseholdFileId;

    if (intentBlob) {
      const intentFolder = DriveApp.getFolderById(settings.folderIdIntent);
      intentBlob.setName(`${regId}_${safeFullName}_意向書.jpg`);
      const newIntentFile = intentFolder.createFile(intentBlob);
      finalIntentFileId = newIntentFile.getId();
      if (oldIntentFileId) {
        trashFileSilently_(oldIntentFileId);
      }
    }

    if (householdBlob) {
      const householdFolder = DriveApp.getFolderById(settings.folderIdHousehold);
      householdBlob.setName(`${regId}_${safeFullName}_戶口名簿.jpg`);
      const newHouseholdFile = householdFolder.createFile(householdBlob);
      finalHouseholdFileId = newHouseholdFile.getId();
      if (oldHouseholdFileId) {
        trashFileSilently_(oldHouseholdFileId);
      }
    }

    // 10. 寫回 E(4)~N(13) 欄（保留 A~D 基本個資與 O~P 電訪審核紀錄）
    const timestamp = formatTaipeiTimestamp_(new Date());

    // 確保時間戳記與 FileID 欄位維持純文字格式，不被試算表自動改寫格式
    sheet.getRange(rowIndex, COL.INTENT_FILE_ID + 1, 1, 2).setNumberFormat('@');
    sheet.getRange(rowIndex, COL.LAST_UPDATED + 1).setNumberFormat('@');

    sheet.getRange(rowIndex, COL.ENGLISH_NAME + 1, 1, 10).setValues([[
      neutralizeFormula_(englishName),
      neutralizeFormula_(email),
      group,
      lang,
      neutralizeFormula_(familyLang),
      finalIntentFileId,
      finalHouseholdFileId,
      '已完成',
      timestamp,
      '待審核'
    ]]);

    SpreadsheetApp.flush();

    return {
      success: true,
      timestamp: timestamp
    };
  } finally {
    lock.releaseLock();
  }
}

// ==================== 試算表與設定輔助函式 ====================

/**
 * 取得試算表（SPREADSHEET_ID 留空時自動取綁定試算表）
 */
function getSpreadsheet_() {
  if (SPREADSHEET_ID && SPREADSHEET_ID.trim() !== '') {
    return SpreadsheetApp.openById(SPREADSHEET_ID.trim());
  }
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('請於 StudentAPI.gs 頂部設定 SPREADSHEET_ID，或將腳本綁定於試算表。');
  }
  return active;
}

/**
 * 依正規化後的 regId 搜尋報到主表（第 2 列起為資料，使用 getDisplayValues 保留前導零）
 */
function findStudentRow_(sheet, normalizedRegId) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return null;
  }
  const values = sheet.getRange(2, 1, lastRow - 1, MAIN_SHEET_COL_COUNT).getDisplayValues();
  for (let i = 0; i < values.length; i++) {
    if (normalizeInput_(values[i][COL.REG_ID]) === normalizedRegId) {
      return {
        rowIndex: i + 2,
        row: values[i]
      };
    }
  }
  return null;
}

/**
 * 讀取「系統設定」工作表（A 欄為鍵，B 欄為值）
 */
function getSystemSettings_(ss) {
  const sheet = ss.getSheetByName(SHEET_SETTINGS);
  const map = {};

  if (sheet && sheet.getLastRow() >= 1) {
    const numRows = sheet.getLastRow();
    const rawValues = sheet.getRange(1, 1, numRows, 2).getValues();
    const displayValues = sheet.getRange(1, 1, numRows, 2).getDisplayValues();

    for (let i = 0; i < numRows; i++) {
      const key = String(displayValues[i][0] || '').trim();
      if (key) {
        map[key] = {
          raw: rawValues[i][1],
          display: String(displayValues[i][1] || '').trim()
        };
      }
    }
  }

  return {
    startTimeRaw: map['START_TIME'] ? map['START_TIME'].raw : '',
    startTimeDisplay: map['START_TIME'] ? map['START_TIME'].display : '',
    endTimeRaw: map['END_TIME'] ? map['END_TIME'].raw : '',
    endTimeDisplay: map['END_TIME'] ? map['END_TIME'].display : '',
    folderIdIntent: map['FOLDER_ID_INTENT'] ? map['FOLDER_ID_INTENT'].display : '',
    folderIdHousehold: map['FOLDER_ID_HOUSEHOLD'] ? map['FOLDER_ID_HOUSEHOLD'].display : '',
    watermarkText: (map['WATERMARK_TEXT'] && map['WATERMARK_TEXT'].display)
      ? map['WATERMARK_TEXT'].display
      : DEFAULT_WATERMARK_TEXT
  };
}

/**
 * 檢查目前時間是否位於 START_TIME ~ END_TIME（Asia/Taipei）期間內
 */
function checkRegistrationPeriod_(settings) {
  const now = new Date();
  const startDate = parseTaipeiDate_(settings.startTimeRaw, settings.startTimeDisplay);
  const endDate = parseTaipeiDate_(settings.endTimeRaw, settings.endTimeDisplay);

  const startStr = startDate
    ? Utilities.formatDate(startDate, TIMEZONE, 'yyyy/MM/dd HH:mm')
    : (settings.startTimeDisplay || '未設定');
  const endStr = endDate
    ? Utilities.formatDate(endDate, TIMEZONE, 'yyyy/MM/dd HH:mm')
    : (settings.endTimeDisplay || '未設定');

  if (startDate && now.getTime() < startDate.getTime()) {
    return {
      isOpen: false,
      message: `尚未開放線上報到（開放期間：${startStr} ～ ${endStr}）。`
    };
  }
  if (endDate && now.getTime() > endDate.getTime()) {
    return {
      isOpen: false,
      message: `線上報到已於 ${endStr} 截止，若有補報到需求請聯繫註冊組。`
    };
  }

  return {
    isOpen: true,
    message: ''
  };
}

/**
 * 將系統設定中的日期值解析為 Asia/Taipei (+08:00) Date 物件
 */
function parseTaipeiDate_(rawVal, displayVal) {
  const str = String(displayVal || '').trim();

  if (str) {
    // 格式 1：2026/07/10 09:00:00 或 2026-07-10 09:00 或 2026-07-10T09:00:00（不含時區偏移）
    const stdMatch = str.match(
      /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/
    );
    if (stdMatch) {
      const y = stdMatch[1];
      const m = stdMatch[2].padStart(2, '0');
      const d = stdMatch[3].padStart(2, '0');
      const hh = (stdMatch[4] || '00').padStart(2, '0');
      const mm = (stdMatch[5] || '00').padStart(2, '0');
      const ss = (stdMatch[6] || '00').padStart(2, '0');
      return new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`);
    }

    // 格式 2：Google 試算表中文時段格式（例如 2026/7/10 上午 9:00:00 / 下午 5:00:00）
    const twMatch = str.match(
      /^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})\s+(上午|下午)\s*(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/
    );
    if (twMatch) {
      const y = twMatch[1];
      const m = twMatch[2].padStart(2, '0');
      const d = twMatch[3].padStart(2, '0');
      let hour = Number(twMatch[5]);
      if (twMatch[4] === '下午' && hour < 12) hour += 12;
      if (twMatch[4] === '上午' && hour === 12) hour = 0;
      const hh = String(hour).padStart(2, '0');
      const mm = twMatch[6].padStart(2, '0');
      const ss = (twMatch[7] || '00').padStart(2, '0');
      return new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+08:00`);
    }

    // 格式 3：含明確時區的 ISO 字串
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
      const isoParsed = new Date(str);
      if (!isNaN(isoParsed.getTime())) {
        return isoParsed;
      }
    }
  }

  // 格式 4：試算表原始 Date 物件
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    return rawVal;
  }

  if (str) {
    const fallback = new Date(str);
    if (!isNaN(fallback.getTime())) {
      return fallback;
    }
  }

  return null;
}

// ==================== 防暴力破解 (CacheService) ====================

function checkRateLimitLock_(regId) {
  const cache = CacheService.getScriptCache();
  const lockKey = `LOCK_${regId}`;
  const lockUntilStr = cache.get(lockKey);

  if (!lockUntilStr) {
    return { locked: false, remainMinutes: 0 };
  }

  const lockUntil = Number(lockUntilStr);
  const remainMs = lockUntil - Date.now();
  if (remainMs <= 0) {
    cache.remove(lockKey);
    return { locked: false, remainMinutes: 0 };
  }

  return {
    locked: true,
    remainMinutes: Math.max(1, Math.ceil(remainMs / 60000))
  };
}

function recordLoginFailure_(regId) {
  const cache = CacheService.getScriptCache();
  const failKey = `FAIL_${regId}`;
  const count = Number(cache.get(failKey) || '0') + 1;

  if (count >= MAX_LOGIN_ATTEMPTS) {
    const lockUntil = Date.now() + LOCK_DURATION_SECONDS * 1000;
    cache.put(`LOCK_${regId}`, String(lockUntil), LOCK_DURATION_SECONDS);
    cache.remove(failKey);
    return { locked: true, remaining: 0 };
  }

  cache.put(failKey, String(count), LOCK_DURATION_SECONDS);
  return { locked: false, remaining: MAX_LOGIN_ATTEMPTS - count };
}

function clearLoginFailure_(regId) {
  const cache = CacheService.getScriptCache();
  cache.removeAll([`FAIL_${regId}`, `LOCK_${regId}`]);
}

// ==================== 圖片解碼與安全輔助函式 ====================

/**
 * 解碼並驗證 Base64 JPEG 圖片（檢查 Data URI、檔案大小上限與 JPEG Magic Number）
 */
function decodeAndValidateJpeg_(dataUrl, label) {
  const str = String(dataUrl || '').trim();
  let base64Body = str;

  if (/^data:/i.test(str)) {
    const mimeMatch = str.match(/^data:image\/jpe?g;base64,([\s\S]+)$/i);
    if (!mimeMatch) {
      throw new Error(`${label}僅接受 JPG 圖片格式，請重新選取照片。`);
    }
    base64Body = mimeMatch[1].replace(/\s+/g, '');
  } else {
    base64Body = str.replace(/\s+/g, '');
  }

  if (!base64Body) {
    throw new Error(`${label}圖片內容異常，請重新選取照片。`);
  }

  // 先以 Base64 長度初篩，避免過大字串耗盡記憶體
  const estimatedBytes = Math.floor(base64Body.length * 0.75);
  if (estimatedBytes > MAX_IMAGE_BYTES) {
    throw new Error(`${label}檔案過大（上限 2MB），請透過報到網頁重新選取讓系統自動壓縮。`);
  }

  let bytes;
  try {
    bytes = Utilities.base64Decode(base64Body);
  } catch (err) {
    throw new Error(`${label}圖片編碼格式錯誤，請重新選取照片。`);
  }

  if (!bytes || bytes.length < 4) {
    throw new Error(`${label}圖片資料損毀，請重新選取照片。`);
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    throw new Error(`${label}檔案超過 2MB 安全上限，請重新選取照片。`);
  }

  // 檢核 JPEG Magic Number：0xFF 0xD8 0xFF（Java 有號位元組對應 -1, -40, -1）
  if (bytes[0] !== -1 || bytes[1] !== -40 || bytes[2] !== -1) {
    throw new Error(`${label}並非有效的 JPG 圖片，請透過報到網頁重新選取照片。`);
  }

  return Utilities.newBlob(bytes, 'image/jpeg', 'upload.jpg');
}

/**
 * 安全建構「需補件」提醒訊息：
 * - 非「需補件」狀態一律回傳空字串 ""
 * - 僅取第一行補件提醒，並移除內部承辦人前綴 [MM/dd HH:mm 姓名] 及潛在個資（身分證號、電話）
 */
function buildSafeFixNote_(reviewStatus, rawNote) {
  if (reviewStatus !== '需補件') {
    return '';
  }
  const lines = String(rawNote || '')
    .split(/\r?\n/)
    .map(function (line) { return line.trim(); })
    .filter(function (line) { return line.length > 0; });

  if (lines.length === 0) {
    return '';
  }

  let firstLine = lines[0].replace(/^\[[^\]]*\]\s*/, '').trim();
  // 過濾潛在身分證字號與電話號碼，避免內部電訪紀錄誤含個資外洩
  firstLine = firstLine.replace(/[A-Za-z][1289]\d{8}/g, '[已隱藏]');
  firstLine = firstLine.replace(/09\d{2}[-\s]?\d{3}[-\s]?\d{3}/g, '[已隱藏]');
  firstLine = firstLine.replace(/0[2-8][-\s]?\d{3,4}[-\s]?\d{4}/g, '[已隱藏]');

  return firstLine;
}

/**
 * 姓名隱碼（例：林小明 -> 林O明、林明 -> 林O、歐陽小明 -> 歐OO明）
 */
function maskName_(name) {
  if (!name) return '';
  const chars = Array.from(name);
  if (chars.length === 1) return chars[0];
  if (chars.length === 2) return chars[0] + 'O';
  return chars[0] + 'O'.repeat(chars.length - 2) + chars[chars.length - 1];
}

/**
 * 擷取純 FileID（同時相容已儲存的純 FileID 與 Drive URL）
 */
function extractFileId_(val) {
  const str = String(val || '').trim();
  if (!str) return '';
  const urlMatch = str.match(/\/d\/([a-zA-Z0-9_-]{10,})/) || str.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (urlMatch) return urlMatch[1];
  if (/^[a-zA-Z0-9_-]{15,}$/.test(str)) return str;
  return '';
}

/**
 * 將舊檔安全移至垃圾桶（若舊檔已不存在則僅記錄警告，不中斷報到流程）
 */
function trashFileSilently_(fileId) {
  const id = extractFileId_(fileId);
  if (!id) return;
  try {
    DriveApp.getFileById(id).setTrashed(true);
  } catch (err) {
    console.warn(`[StudentAPI] 無法移除舊檔 (${id}):`, err.message);
  }
}

/**
 * 清理檔名中不安全字元
 */
function sanitizeFileName_(name) {
  return String(name || '').replace(/[\\\/:*?"<>|\r\n]/g, '').trim();
}

/**
 * 防止試算表公式注入（若文字以 = + - @ 開頭，加上前導單引號使其維持純文字）
 */
function neutralizeFormula_(val) {
  const str = String(val || '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * 去除空白並轉大寫（用於 regId 與 idNumber）
 */
function normalizeInput_(val) {
  return String(val || '').replace(/\s+/g, '').toUpperCase();
}

/**
 * 固定時間字串比對（降低時序側通道風險）
 */
function secureEqual_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * 格式化 Asia/Taipei 時間戳記：yyyy/MM/dd HH:mm:ss
 */
function formatTaipeiTimestamp_(date) {
  return Utilities.formatDate(date, TIMEZONE, 'yyyy/MM/dd HH:mm:ss');
}

/**
 * 建立標準 JSON 回應
 */
function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
