// =============================================================
// [구글 Apps Script 통신 코어 v2.0 - 1/3: 세션 토큰, JSON POST 및 API 래퍼]
// 분할 출처: js/api-gas.js (수정 B안 1-1단계)
// 로드 순서: js/state-utils.js, js/pwa-env.js 이후 /
//            js/api-gas-sync.js, js/api-gas.js 보다 먼저 로드되어야 함
// 의존성: js/state-utils.js(safeStorage, showToast, openModal),
//         js/pwa-env.js(isValidGasUrl, normalizeGasUrlKey),
//         js/app.js(showTab, renderAllViews - 런타임 호출),
//         js/views-admin.js(clearTimeSlotsDirty, clearBasicSettingsDirty - 런타임 호출)
//
// [보안 전환(v2.0) 아키텍처 설계 요약]
// 1. 비밀 정보 비노출:
//    - public doGet(?action=getSystemData)은 관리자 비밀번호(B5), 관리자 아이디(B4),
//      봉사위원 연락처(members), 시트 URL/ID를 절대 내려주지 않습니다.
//    - 클라이언트도 data.adminPassword를 무시하고 기존 lib_admin_pw 캐시를 제거합니다.
// 2. 서버 세션 토큰 인증:
//    - 로그인은 POST { action: 'adminLogin', id, password }로 서버에서 검증합니다.
//    - 발급된 랜덤 토큰은 브라우저 sessionStorage에만 저장(탭 종료 시 자동 만료)하고,
//      서버는 토큰의 SHA-256 해시와 유효기간(6시간)만 CacheService에 저장합니다.
//    - 관리자 비밀번호·아이디 변경 시 tokenVersion(PropertiesService)을 올려
//      다른 기기에 남아 있던 이전 세션을 즉시 무효화합니다.
// 3. 권한별 엔드포인트 분리:
//    - 관리자 전용: getAdminData, setupStandardSheets, saveSystemConfig,
//      saveTimeSlots, saveAdminAccount, saveExcelBatch, saveMembers,
//      saveRoster, createMonthlySheet, resetNewSemester, requestSOS, cancelSOS
//    - 봉사자/혼합: applySOS, applySubstitute(선착순), requestSubstitute,
//      cancelSubstitute(본인/관리자), saveAttendanceCheck(서버가 adminToken으로 권한 판별)
// =============================================================

// -------------------------------------------------------------
// 0. 내부 URL 및 저장소 보조 헬퍼
// -------------------------------------------------------------

// 현재 전역에 설정된 Apps Script 웹 앱 URL 반환
function _getCoreActiveGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

// 비교용 GAS URL 정규화 (쿼리/해시/끝 슬래시 제거, pwa-env.js 헬퍼 우선 사용)
function _normalizeCoreGasUrlKey(url) {
  const withoutQuery = String(url || '').split('#')[0].split('?')[0].trim();
  if (typeof normalizeGasUrlKey === 'function') {
    return normalizeGasUrlKey(withoutQuery);
  }
  return withoutQuery.replace(/\/+$/, '');
}

// 두 URL이 동일한 학교 시트 웹 앱을 가리키는지 비교
function _isSameGasUrl(urlA, urlB) {
  const keyA = _normalizeCoreGasUrlKey(urlA);
  const keyB = _normalizeCoreGasUrlKey(urlB);
  return !!(keyA && keyB && keyA === keyB);
}

// safeStorage 안전 제거 헬퍼
function _safeRemoveLocal(key) {
  try {
    if (typeof safeStorage !== 'undefined' && safeStorage) {
      safeStorage.removeItem(key);
    }
  } catch (e) {}
}

// safeStorage 안전 저장 헬퍼
function _safeSetLocal(key, value) {
  try {
    if (typeof safeStorage !== 'undefined' && safeStorage) {
      safeStorage.setItem(key, value);
    }
  } catch (e) {}
}

// showToast 안전 호출 헬퍼
function _safeToast(message) {
  if (typeof showToast === 'function') {
    showToast(message);
  }
}

// -------------------------------------------------------------
// 1. 관리자 서버 세션 토큰 저장소 및 인증 헬퍼 (sessionStorage 우선)
// -------------------------------------------------------------
const ADMIN_TOKEN_STORAGE_KEY = 'lib_admin_token';
const ADMIN_TOKEN_EXP_STORAGE_KEY = 'lib_admin_token_exp';

const _adminTokenMemoryFallback = {};
const safeSessionStorage = {
  getItem(key) {
    try { return sessionStorage.getItem(key); } catch (e) { return _adminTokenMemoryFallback[key] || null; }
  },
  setItem(key, value) {
    try { sessionStorage.setItem(key, value); } catch (e) { _adminTokenMemoryFallback[key] = String(value); }
  },
  removeItem(key) {
    try { sessionStorage.removeItem(key); } catch (e) { delete _adminTokenMemoryFallback[key]; }
  }
};

// 과거 버전에 로컬스토리지로 저장됐던 평문 관리자 비밀번호 흔적 제거
function clearLegacyStoredPassword() {
  _safeRemoveLocal('lib_admin_pw');
}

// 현재 유효한 관리자 세션 토큰 조회 (만료 또는 손상 시 자동 삭제)
function getAdminToken() {
  const token = String(safeSessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) || '').trim();
  if (!token) return '';

  const rawExp = safeSessionStorage.getItem(ADMIN_TOKEN_EXP_STORAGE_KEY);
  if (rawExp !== null && rawExp !== '') {
    const expMs = Number(rawExp);
    if (!Number.isFinite(expMs) || expMs <= 0 || Date.now() >= expMs) {
      clearAdminToken();
      return '';
    }
  }
  return token;
}

// 서버가 발급한 관리자 세션 토큰 저장
function setAdminToken(token, expiresInSec) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    clearAdminToken();
    return;
  }
  const ttlSec = Math.max(60, parseInt(expiresInSec, 10) || 21600);
  const expMs = Date.now() + ttlSec * 1000;
  safeSessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, cleanToken);
  safeSessionStorage.setItem(ADMIN_TOKEN_EXP_STORAGE_KEY, String(expMs));
}

// 로컬 관리자 세션 토큰 삭제
function clearAdminToken() {
  safeSessionStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
  safeSessionStorage.removeItem(ADMIN_TOKEN_EXP_STORAGE_KEY);
}

// 유효한 관리자 세션 토큰 보유 여부
function hasValidAdminToken() {
  return !!getAdminToken();
}

// 서버에서 AUTH_REQUIRED 응답 수신 시 세션 만료 공통 처리
function handleAdminAuthExpired(message) {
  const hadSession = hasValidAdminToken() || (typeof isAdminLoggedIn !== 'undefined' && !!isAdminLoggedIn);
  clearAdminToken();
  clearLegacyStoredPassword();

  if (typeof isAdminLoggedIn !== 'undefined') isAdminLoggedIn = false;
  if (typeof activeEditingSlotId !== 'undefined') activeEditingSlotId = null;

  // 공용 PC 개인정보 보호: 시트 연동 상태에서 세션 만료 시 연락처 명부 캐시 즉시 정리
  if (_getCoreActiveGasUrl()) {
    if (typeof membersData !== 'undefined') membersData = [];
    _safeRemoveLocal('lib_cache_members');
  }

  // 비로그인 상태로 전환되므로 기본 설정 편집 보호 플래그를 정리해 공개 동기화 복귀 보장
  if (typeof clearBasicSettingsDirty === 'function') {
    clearBasicSettingsDirty();
  }

  const headerBtnText = document.getElementById('adminHeaderBtnText');
  if (headerBtnText) headerBtnText.textContent = '관리자';

  if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'admin' && typeof showTab === 'function') {
    showTab('today', false);
  }
  if (typeof renderAllViews === 'function') renderAllViews();

  // 폴링 등에서 중복 토스트/모달이 반복되지 않도록 5초 쿨다운 적용
  const now = Date.now();
  if (hadSession && (!window._authExpiredNotifiedAt || now - window._authExpiredNotifiedAt > 5000)) {
    window._authExpiredNotifiedAt = now;
    _safeToast(message || '⚠️ 관리자 세션이 만료되었습니다. 다시 로그인해 주세요.');
    if (typeof openModal === 'function') openModal('adminLoginModal');
  }
}

// -------------------------------------------------------------
// 2. 중앙 집중형 JSON POST 통신 레이어 (no-cors 제거, 실제 응답 검증)
// -------------------------------------------------------------

// 표준 실패 응답 객체 생성 헬퍼
function _buildGasErrorResult(message, code, networkError, rawErr) {
  return {
    ok: false,
    data: {
      status: 'error',
      code: code || (networkError ? 'NETWORK_ERROR' : 'REQUEST_FAILED'),
      message: message || '요청 처리에 실패했습니다.'
    },
    networkError: !!networkError,
    error: rawErr || null
  };
}

// Apps Script 웹 앱으로 JSON POST 전송 후 실제 JSON 응답 검증
// - 대용량 전송(saveExcelBatch, saveRoster 등)은 keepalive: false 기본 유지 (64KB 제한 회피)
// - text/plain 헤더를 사용하여 CORS 프리플라이트(OPTIONS)를 발생시키지 않음
async function postGasJson(payload, options = {}) {
  const targetUrl = String(options.url || _getCoreActiveGasUrl() || '').trim();
  if (!targetUrl || (typeof isValidGasUrl === 'function' && !isValidGasUrl(targetUrl))) {
    return _buildGasErrorResult('유효한 구글 시트 웹 앱 URL이 설정되어 있지 않습니다.', 'NO_GAS_URL', false);
  }

  let bodyJson = '';
  try {
    const bodyPayload = Object.assign({}, payload || {});
    if (options.includeAuth !== false && !bodyPayload.adminToken) {
      const token = getAdminToken();
      if (token) bodyPayload.adminToken = token;
    }
    bodyJson = JSON.stringify(bodyPayload);
  } catch (serializeErr) {
    return _buildGasErrorResult('요청 데이터를 변환하는 중 오류가 발생했습니다.', 'SERIALIZE_ERROR', false, serializeErr);
  }

  const fetchInit = {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: bodyJson
  };
  if (options.keepalive) fetchInit.keepalive = true;

  try {
    const res = await fetch(targetUrl, fetchInit);
    if (!res.ok) {
      return _buildGasErrorResult(`서버 통신 오류 (HTTP ${res.status})`, `HTTP_${res.status}`, false);
    }

    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (parseErr) {
      // 배포 액세스 권한 미설정("모든 사용자" 누락) 시 Google 로그인 HTML 페이지가 반환됨
      return _buildGasErrorResult(
        '서버 응답을 해석할 수 없습니다. Apps Script 배포 권한이 "모든 사용자"인지 확인해 주세요.',
        'INVALID_JSON_RESPONSE',
        false,
        parseErr
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      return _buildGasErrorResult('비정상적인 서버 응답입니다.', 'INVALID_RESPONSE', false);
    }

    if (parsed.status === 'success') {
      return { ok: true, data: parsed, networkError: false };
    }

    // 요청 도중 다른 학교로 전환됐거나 연동 해제된 경우, 지연된 AUTH_REQUIRED로 현재 세션을 끊지 않음
    if (parsed.code === 'AUTH_REQUIRED' && !options.skipAuthExpiredHandler) {
      if (_isSameGasUrl(_getCoreActiveGasUrl(), targetUrl)) {
        handleAdminAuthExpired(parsed.message);
      }
    }

    return { ok: false, data: parsed, networkError: false };
  } catch (err) {
    return _buildGasErrorResult('네트워크 연결 상태를 확인해 주세요.', 'NETWORK_ERROR', true, err);
  }
}

// 공통 POST 액션 래퍼 (실패 시 실제 서버 오류 메시지 안내, 학교 전환 지연 응답 토스트 억제)
function postGasAction(payload, options = {}) {
  const reqGasUrl = String(options.url || _getCoreActiveGasUrl() || '').trim();
  if (!reqGasUrl) {
    return Promise.resolve(_buildGasErrorResult('구글 시트가 연동되어 있지 않습니다.', 'NO_GAS_URL', false));
  }
  return postGasJson(payload, Object.assign({}, options, { url: reqGasUrl })).then(res => {
    const stillSameSchool = _isSameGasUrl(_getCoreActiveGasUrl(), reqGasUrl);
    if (!res.ok && !options.silentError && stillSameSchool) {
      const msg = (res.data && res.data.message) || '시트 저장에 실패했습니다.';
      if (!(res.data && res.data.code === 'AUTH_REQUIRED')) {
        _safeToast(`⚠️ 시트 반영 실패: ${msg}`);
      }
    }
    return res;
  });
}

// -------------------------------------------------------------
// 3. 서버 인증 및 대타/시간대 전용 API 래퍼
// -------------------------------------------------------------

// 관리자 로그인 (POST -> 서버 SHA-256 검증 -> 세션 토큰 발급)
async function adminLoginViaGas(inputId, inputPw) {
  const reqGasUrl = _getCoreActiveGasUrl();
  const res = await postGasJson(
    {
      action: 'adminLogin',
      id: String(inputId || '').trim(),
      password: String(inputPw || '').trim()
    },
    { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }
  );

  // 요청 도중 학교 시트가 전환됐으면 이전 학교 토큰이 새 학교 세션에 저장되지 않도록 폐기
  if (!_isSameGasUrl(_getCoreActiveGasUrl(), reqGasUrl)) {
    return _buildGasErrorResult('로그인 중 학교 시트가 변경되었습니다. 다시 로그인해 주세요.', 'SCHOOL_SWITCHED', false);
  }

  if (res.ok && res.data && res.data.adminToken) {
    setAdminToken(res.data.adminToken, res.data.expiresInSec);
    clearLegacyStoredPassword();

    if (res.data.adminName) {
      const nextAdminName = String(res.data.adminName).trim();
      if (typeof adminName !== 'undefined') adminName = nextAdminName;
      _safeSetLocal('lib_admin_name', nextAdminName);
    }
    if (res.data.adminId) {
      const nextAdminId = String(res.data.adminId).trim();
      if (typeof adminId !== 'undefined') adminId = nextAdminId;
      _safeSetLocal('lib_admin_id', nextAdminId);
    }
    if (res.data.spreadsheetUrl) {
      const rawSheetUrl = String(res.data.spreadsheetUrl).trim();
      if (/^https:\/\//i.test(rawSheetUrl)) {
        if (typeof connectedSheetUrl !== 'undefined') connectedSheetUrl = rawSheetUrl;
        _safeSetLocal('lib_connected_sheet_url', rawSheetUrl);
      }
    }
    if (res.data.spreadsheetId) {
      const rawSheetId = String(res.data.spreadsheetId).trim();
      if (/^[a-zA-Z0-9-_]+$/.test(rawSheetId)) {
        if (typeof connectedSheetId !== 'undefined') connectedSheetId = rawSheetId;
        _safeSetLocal('lib_connected_sheet_id', rawSheetId);
      }
    }
  }
  return res;
}

// 관리자 로그아웃 (서버 토큰 해시 즉시 폐기 + 로컬 토큰 제거)
function adminLogoutViaGas(overrideUrl, overrideToken) {
  const token = String(overrideToken || getAdminToken() || '').trim();
  const targetUrl = String(overrideUrl || _getCoreActiveGasUrl() || '').trim();
  if (!overrideToken) clearAdminToken();

  if (token && targetUrl && (typeof isValidGasUrl !== 'function' || isValidGasUrl(targetUrl))) {
    return postGasJson(
      { action: 'adminLogout', adminToken: token },
      { url: targetUrl, includeAuth: false, skipAuthExpiredHandler: true, keepalive: true }
    ).catch(() => {});
  }
  return Promise.resolve();
}

// 현재 보유 중인 관리자 토큰의 서버 유효성 검증
async function verifyAdminSessionViaGas() {
  const reqGasUrl = _getCoreActiveGasUrl();
  const token = getAdminToken();
  if (!reqGasUrl || !token) return false;

  const res = await postGasJson(
    { action: 'verifyAdminToken', adminToken: token },
    { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }
  );

  if (!_isSameGasUrl(_getCoreActiveGasUrl(), reqGasUrl)) return false;
  if (res.ok && res.data && res.data.valid) return true;
  if (res.data && res.data.code === 'AUTH_REQUIRED') {
    handleAdminAuthExpired(res.data.message);
  }
  return false;
}

// 관리자 계정 변경 전용 호출 (아이디/비밀번호 변경 시 재발급된 토큰 자동 교체)
async function saveAdminAccountViaGas(accountPayload) {
  const reqGasUrl = _getCoreActiveGasUrl();
  const res = await postGasJson(
    Object.assign({ action: 'saveAdminAccount' }, accountPayload || {}),
    { url: reqGasUrl }
  );
  if (res.ok && res.data && res.data.adminToken && _isSameGasUrl(_getCoreActiveGasUrl(), reqGasUrl)) {
    setAdminToken(res.data.adminToken, res.data.expiresInSec);
  }
  return res;
}

// 시간대(B12) 단독 저장 (B2:B5 도서관명·관리자 계정 덮어쓰기 원천 차단)
function syncTimeSlotsToGas(slots) {
  const reqGasUrl = _getCoreActiveGasUrl();
  if (!reqGasUrl) return Promise.resolve({ ok: false, data: null, networkError: false });

  return postGasAction(
    { action: 'saveTimeSlots', timeSlots: Array.isArray(slots) ? slots : [] },
    { url: reqGasUrl, keepalive: true }
  ).then(res => {
    if (res && res.ok && _isSameGasUrl(_getCoreActiveGasUrl(), reqGasUrl) && typeof clearTimeSlotsDirty === 'function') {
      clearTimeSlotsDirty();
    }
    return res;
  });
}

// 개인 대타 선착순 수락 (LockService 기반 중복 지원 차단, 비인증 호출)
function applySubstituteViaGas(slotKey, applicantName) {
  return postGasJson(
    { action: 'applySubstitute', slotKey, applicantName, _internalRetry: true },
    { includeAuth: false, skipAuthExpiredHandler: true }
  );
}

// 개인 대타 요청 등록 (기존 확정/긴급구인 슬롯 덮어쓰기 차단, 비인증 호출)
function requestSubstituteViaGas(slotKey, requester, reason) {
  return postGasJson(
    { action: 'requestSubstitute', slotKey, requester, reason, _internalRetry: true },
    { includeAuth: false, skipAuthExpiredHandler: true }
  );
}

// 개인 대타 요청 취소 (관리자는 토큰으로 전체, 봉사자는 본인 대기 건만 가능)
function cancelSubstituteViaGas(slotKey, requesterName) {
  const hasAdmin = hasValidAdminToken();
  return postGasJson(
    {
      action: 'cancelSubstitute',
      slotKey,
      requesterName: requesterName || '',
      _internalRetry: true
    },
    { includeAuth: true, skipAuthExpiredHandler: !hasAdmin }
  );
}
