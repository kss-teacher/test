// =============================================================
// [구글 Apps Script 클라우드 동기화 v2.0: 서버 토큰 인증, 무결성 큐 및 Code.gs 생성기]
// 의존성: js/state-utils.js, js/pwa-env.js, js/share-print.js(선택),
//         js/sos-engine.js(선택), js/views-admin.js(선택)
//
// [보안 전환(1번) 아키텍처 설계 요약]
// 1. 비밀 정보 비노출:
//    - public doGet(?action=getSystemData)은 관리자 비밀번호(B5), 관리자 아이디(B4),
//      봉사위원 연락처(members), 시트 URL/ID를 절대 내려주지 않습니다.
//    - 클라이언트도 data.adminPassword를 무시하고 기존 lib_admin_pw 캐시를 제거합니다.
// 2. 서버 세션 토큰 인증:
//    - 로그인은 POST { action: 'adminLogin', id, password }로 서버에서 검증합니다.
//    - 비밀번호 비교는 SHA-256 + 상수 시간 비교(constantTimeEqual_)로 수행하며,
//      10회 연속 실패 시 5분간 로그인 시도를 잠급니다(CacheService 공유 카운터).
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
//    - 레거시 호환 주의: Code.gs 신규 버전 배포는 js/sos-engine.js,
//      js/views-admin.js, js/app.js 수정 완료 직후에 진행하는 것을 권장합니다.
// =============================================================

// -------------------------------------------------------------
// 1. 관리자 서버 세션 토큰 저장소 및 인증 헬퍼 (sessionStorage 우선)
// -------------------------------------------------------------
const ADMIN_TOKEN_STORAGE_KEY = 'lib_admin_token';
const ADMIN_TOKEN_EXP_STORAGE_KEY = 'lib_admin_token_exp';
const PENDING_ATT_TTL_MS = 30 * 60 * 1000;      // 출석 대기 큐 최대 보존 시간(30분)
const PENDING_ATT_RETRY_COOLDOWN_MS = 15000;    // 출석 재전송 최소 간격(15초)
const PENDING_ATT_MAX_RETRIES = 5;              // 항목당 최대 재전송 횟수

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
  try { safeStorage.removeItem('lib_admin_pw'); } catch (e) {}
}

// 현재 유효한 관리자 세션 토큰 조회 (만료 시 자동 삭제)
function getAdminToken() {
  const token = String(safeSessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY) || '').trim();
  if (!token) return '';
  const expMs = Number(safeSessionStorage.getItem(ADMIN_TOKEN_EXP_STORAGE_KEY) || 0);
  if (expMs > 0 && Date.now() >= expMs) {
    clearAdminToken();
    return '';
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
  const hadSession = hasValidAdminToken() || (typeof isAdminLoggedIn !== 'undefined' && isAdminLoggedIn);
  clearAdminToken();
  clearLegacyStoredPassword();

  if (typeof isAdminLoggedIn !== 'undefined') isAdminLoggedIn = false;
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
    showToast(message || '⚠️ 관리자 세션이 만료되었습니다. 다시 로그인해 주세요.');
    if (typeof openModal === 'function') openModal('adminLoginModal');
  }
}

// -------------------------------------------------------------
// 2. 중앙 집중형 JSON POST 통신 레이어 (no-cors 제거, 실제 응답 검증)
// -------------------------------------------------------------
function _buildGasErrorResult(message, code, networkError, rawErr) {
  return {
    ok: false,
    data: { status: 'error', code: code || (networkError ? 'NETWORK_ERROR' : 'REQUEST_FAILED'), message: message || '요청 처리에 실패했습니다.' },
    networkError: !!networkError,
    error: rawErr || null
  };
}

// Apps Script 웹 앱으로 JSON POST 전송 후 실제 JSON 응답 검증
// - 대용량 전송(saveExcelBatch, saveRoster 등)은 keepalive: false 기본 유지 (64KB 제한 회피)
// - text/plain 헤더를 사용하여 CORS 프리플라이트(OPTIONS)를 발생시키지 않음
async function postGasJson(payload, options = {}) {
  const targetUrl = String(options.url || (typeof gasApiUrl !== 'undefined' ? gasApiUrl : '') || '').trim();
  if (!targetUrl || (typeof isValidGasUrl === 'function' && !isValidGasUrl(targetUrl))) {
    return _buildGasErrorResult('유효한 구글 시트 웹 앱 URL이 설정되어 있지 않습니다.', 'NO_GAS_URL', false);
  }

  const bodyPayload = Object.assign({}, payload || {});
  if (options.includeAuth !== false && !bodyPayload.adminToken) {
    const token = getAdminToken();
    if (token) bodyPayload.adminToken = token;
  }

  const fetchInit = {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(bodyPayload)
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

    if (parsed.code === 'AUTH_REQUIRED' && !options.skipAuthExpiredHandler) {
      handleAdminAuthExpired(parsed.message);
    }

    return { ok: false, data: parsed, networkError: false };
  } catch (err) {
    return _buildGasErrorResult('네트워크 연결 상태를 확인해 주세요.', 'NETWORK_ERROR', true, err);
  }
}

// 공통 POST 액션 래퍼 (실패 시 실제 서버 오류 메시지 안내)
function postGasAction(payload, options = {}) {
  if (!String(gasApiUrl || '').trim()) {
    return Promise.resolve(_buildGasErrorResult('구글 시트가 연동되어 있지 않습니다.', 'NO_GAS_URL', false));
  }
  return postGasJson(payload, options).then(res => {
    if (!res.ok && !options.silentError) {
      const msg = (res.data && res.data.message) || '시트 저장에 실패했습니다.';
      if (!(res.data && res.data.code === 'AUTH_REQUIRED')) {
        showToast(`⚠️ 시트 반영 실패: ${msg}`);
      }
    }
    return res;
  });
}

// -------------------------------------------------------------
// 3. 서버 인증 및 대타/시간대 전용 API 래퍼 (Step 2~3 모듈 연동용)
// -------------------------------------------------------------

// 관리자 로그인 (POST -> 서버 SHA-256 검증 -> 세션 토큰 발급)
async function adminLoginViaGas(inputId, inputPw) {
  const res = await postGasJson(
    { action: 'adminLogin', id: String(inputId || '').trim(), password: String(inputPw || '').trim() },
    { includeAuth: false, skipAuthExpiredHandler: true }
  );

  if (res.ok && res.data && res.data.adminToken) {
    setAdminToken(res.data.adminToken, res.data.expiresInSec);
    clearLegacyStoredPassword();

    if (res.data.adminName) {
      adminName = String(res.data.adminName).trim();
      safeStorage.setItem('lib_admin_name', adminName);
    }
    if (res.data.adminId) {
      adminId = String(res.data.adminId).trim();
      safeStorage.setItem('lib_admin_id', adminId);
    }
    if (res.data.spreadsheetUrl) {
      connectedSheetUrl = String(res.data.spreadsheetUrl).trim();
      safeStorage.setItem('lib_connected_sheet_url', connectedSheetUrl);
    }
    if (res.data.spreadsheetId) {
      connectedSheetId = String(res.data.spreadsheetId).trim();
      safeStorage.setItem('lib_connected_sheet_id', connectedSheetId);
    }
  }
  return res;
}

// 관리자 로그아웃 (서버 토큰 해시 즉시 폐기 + 로컬 토큰 제거)
function adminLogoutViaGas(overrideUrl, overrideToken) {
  const token = String(overrideToken || getAdminToken() || '').trim();
  const targetUrl = String(overrideUrl || gasApiUrl || '').trim();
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
  const token = getAdminToken();
  if (!token) return false;
  const res = await postGasJson(
    { action: 'verifyAdminToken', adminToken: token },
    { includeAuth: false, skipAuthExpiredHandler: true }
  );
  if (res.ok && res.data && res.data.valid) return true;
  if (res.data && res.data.code === 'AUTH_REQUIRED') {
    handleAdminAuthExpired(res.data.message);
  }
  return false;
}

// 관리자 계정 변경 전용 호출 (아이디/비밀번호 변경 시 재발급된 토큰 자동 교체)
async function saveAdminAccountViaGas(accountPayload) {
  const res = await postGasJson(Object.assign({ action: 'saveAdminAccount' }, accountPayload || {}));
  if (res.ok && res.data && res.data.adminToken) {
    setAdminToken(res.data.adminToken, res.data.expiresInSec);
  }
  return res;
}

// 시간대(B12) 단독 저장 (B2:B5 도서관명·관리자 계정 덮어쓰기 원천 차단)
function syncTimeSlotsToGas(slots) {
  if (!String(gasApiUrl || '').trim()) return Promise.resolve({ ok: false, data: null });
  return postGasAction(
    { action: 'saveTimeSlots', timeSlots: Array.isArray(slots) ? slots : [] },
    { keepalive: true }
  ).then(res => {
    if (res.ok && typeof clearTimeSlotsDirty === 'function') {
      clearTimeSlotsDirty();
    }
    return res;
  });
}

// 개인 대타 선착순 수락(LockService 기반 중복 지원 차단)
function applySubstituteViaGas(slotKey, applicantName) {
  return postGasJson(
    { action: 'applySubstitute', slotKey, applicantName, _internalRetry: true },
    { includeAuth: false }
  );
}

// 개인 대타 요청 등록 (기존 확정/긴급구인 슬롯 덮어쓰기 차단)
function requestSubstituteViaGas(slotKey, requester, reason) {
  return postGasJson(
    { action: 'requestSubstitute', slotKey, requester, reason, _internalRetry: true },
    { includeAuth: false }
  );
}

// 개인 대타 요청 취소 (관리자는 토큰으로 전체, 봉사자는 본인 대기 건만 가능)
function cancelSubstituteViaGas(slotKey, requesterName) {
  return postGasJson({
    action: 'cancelSubstitute',
    slotKey,
    requesterName: requesterName || '',
    _internalRetry: true
  });
}

// -------------------------------------------------------------
// 4. 출석 대기 큐(lib_pending_attendance) 안전 병합 및 재전송 엔진
// -------------------------------------------------------------
function reconcilePendingAttendanceWithServer(serverAttendance, reqGasUrl, reqSeq) {
  const mergedAttendance = Object.assign({}, serverAttendance || {});
  let pendingMap = {};
  try {
    const parsed = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      pendingMap = parsed;
    }
  } catch (e) {
    pendingMap = {};
  }

  window._pendingAttendanceInFlight = window._pendingAttendanceInFlight || {};
  const effectiveTodayKst = (typeof getKoreaTodayStr === 'function') ? getKoreaTodayStr() : '';
  const hasAdmin = hasValidAdminToken();
  const now = Date.now();
  let pendingDirty = false;

  Object.keys(pendingMap).forEach(pKey => {
    const pRec = pendingMap[pKey];

    // 1) 손상·널 항목 즉시 폐기 (TypeError로 전체 동기화가 중단되는 문제 차단)
    if (!pRec || typeof pRec !== 'object' || !pRec.date || !pRec.time || !pRec.name || pRec.name === '공석') {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    // 2) 레거시 항목에 타임스탬프 보정
    if (!pRec.ts) {
      pRec.ts = now;
      pendingDirty = true;
    }

    const isAdminEntry = !!pRec.isAdmin;
    const retries = Number(pRec.retryCount || 0);

    // 3) TTL 초과, 최대 재시도 초과, 비관리자 과거/미래 날짜 항목 즉시 폐기
    if ((now - pRec.ts > PENDING_ATT_TTL_MS) || retries >= PENDING_ATT_MAX_RETRIES) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }
    if (!isAdminEntry && effectiveTodayKst && pRec.date !== effectiveTodayKst) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    const slotKey = pRec.slotKey || pKey;
    const slotServerRec = mergedAttendance[pKey] || mergedAttendance[slotKey];
    const nameServerRec = mergedAttendance[`${pRec.date}_${pRec.time}_${pRec.name}`];
    const serverRec = slotServerRec || nameServerRec;

    // 4) 이미 서버에 동일 인물·동일 상태로 반영 완료 -> 큐 제거
    if (serverRec && serverRec.status === pRec.status && (!serverRec.name || serverRec.name === pRec.name)) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    // 5) 타 기기에서 다른 근무자로 교체·출석 기록된 경우 -> 덮어쓰기 금지 및 큐 제거
    if (slotServerRec && slotServerRec.name && slotServerRec.name !== pRec.name) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    // 6) 서버의 동일 인물 기록 시각이 로컬 대기 기록보다 최신이면(예: 관리자 취소) 서버 우선
    if (slotServerRec && slotServerRec.name === pRec.name && Number(slotServerRec.updatedAtMs || 0) >= Number(pRec.ts || 0)) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    // 재전송 대상 조건: 출석 'O' (또는 관리자 토큰 보유 시 관리자 'X' 취소)
    const shouldKeepLocal = (pRec.status === 'O') || (isAdminEntry && hasAdmin && pRec.status === 'X');
    if (!shouldKeepLocal) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    mergedAttendance[pKey] = pRec;
    if (pRec.name && pRec.name !== '공석') {
      mergedAttendance[`${pRec.date}_${pRec.time}_${pRec.name}`] = pRec;
    }

    // 관리자 전용 기록은 유효한 adminToken이 있을 때만 재전송 (isAdmin: false 오발송 방지)
    if (isAdminEntry && !hasAdmin) return;

    // 재전송 쿨다운 및 동일 키 중복 요청 방지
    if (window._pendingAttendanceInFlight[pKey]) return;
    if (now - Number(pRec.lastRetryAt || 0) < PENDING_ATT_RETRY_COOLDOWN_MS) return;

    pRec.lastRetryAt = now;
    pRec.retryCount = retries + 1;
    pendingMap[pKey] = pRec;
    pendingDirty = true;
    window._pendingAttendanceInFlight[pKey] = true;

    postGasJson(
      {
        action: 'saveAttendanceCheck',
        slotKey: slotKey,
        date: pRec.date,
        time: pRec.time,
        roleIdx: pRec.roleIdx || '1',
        name: pRec.name,
        status: pRec.status,
        _internalRetry: true
      },
      { url: reqGasUrl, includeAuth: true, keepalive: true, skipAuthExpiredHandler: true }
    ).then(res => {
      delete window._pendingAttendanceInFlight[pKey];
      // 요청 도중 학교 전환/연동 해제가 발생했으면 이전 큐를 건드리지 않음
      if (String(gasApiUrl || '').trim() !== reqGasUrl) return;

      let latestPending = {};
      try {
        const raw = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) latestPending = raw;
      } catch (e) {}

      // 대기 중 같은 키가 새 타임스탬프로 덮어써졌으면 건드리지 않음
      if (!latestPending[pKey] || Number(latestPending[pKey].ts || 0) !== Number(pRec.ts || 0)) return;

      if (res.ok) {
        delete latestPending[pKey];
        safeStorage.setItem('lib_pending_attendance', JSON.stringify(latestPending));
        return;
      }

      const errCode = res.data && res.data.code;
      // 영구 거부(날짜 제한, 권한 없음, 충돌, 공석/마감, 잘못된 입력) 시 무한 루프 차단 및 큐 즉시 폐기
      if (!res.networkError && errCode !== 'LOCK_BUSY') {
        delete latestPending[pKey];
        safeStorage.setItem('lib_pending_attendance', JSON.stringify(latestPending));
        if (typeof fetchGasData === 'function') fetchGasData(true);
      }
    }).catch(() => {
      delete window._pendingAttendanceInFlight[pKey];
    });
  });

  if (pendingDirty && String(gasApiUrl || '').trim() === reqGasUrl && reqSeq === window._gasFetchSeq) {
    safeStorage.setItem('lib_pending_attendance', JSON.stringify(pendingMap));
  }

  return mergedAttendance;
}

// -------------------------------------------------------------
// 5. 구글 시트 전체 데이터 동기화 (인증 시 POST getAdminData, 비인증 시 GET)
// -------------------------------------------------------------
function applyServerSystemData(data, reqGasUrl, reqSeq, silent) {
  if (String(gasApiUrl || '').trim() !== reqGasUrl || reqSeq !== window._gasFetchSeq) return;
  if (!data || typeof data !== 'object') return;

  const statusBadge = document.getElementById('sheetConnectionStatusBadge');
  clearLegacyStoredPassword();

  // 인증된 응답에 포함된 시트 메타데이터 갱신 (비인증 응답에서는 빈 값으로 전달됨)
  if (data.spreadsheetUrl) {
    connectedSheetUrl = String(data.spreadsheetUrl).trim();
    safeStorage.setItem('lib_connected_sheet_url', connectedSheetUrl);
  }
  if (data.spreadsheetId) {
    connectedSheetId = String(data.spreadsheetId).trim();
    safeStorage.setItem('lib_connected_sheet_id', connectedSheetId);
  }
  updateConnectedSheetUI();

  if (data.libraryName) {
    orgName = String(data.libraryName).trim();
    safeStorage.setItem('lib_org_name', orgName);
  }

  const activeEl = document.activeElement;
  if (data.adminName) {
    adminName = String(data.adminName).trim();
    safeStorage.setItem('lib_admin_name', adminName);
    const admNameIn = document.getElementById('cfgAdminNameInput');
    if (admNameIn && activeEl !== admNameIn) admNameIn.value = adminName;
  }
  if (data.adminId) {
    adminId = String(data.adminId).trim();
    safeStorage.setItem('lib_admin_id', adminId);
    const admIdIn = document.getElementById('cfgAdminIdInput');
    if (admIdIn && activeEl !== admIdIn) admIdIn.value = adminId;
  }
  // 보안 정책: data.adminPassword는 응답에 포함되더라도 절대 메모리·스토리지에 저장하지 않음

  if (data.cycleType) {
    cycleType = String(data.cycleType).trim();
    safeStorage.setItem('lib_cycle_type', cycleType);
  }
  if (data.slotCapacity) {
    slotCapacity = Math.max(1, parseInt(data.slotCapacity, 10) || slotCapacity);
    safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
  }
  if (Array.isArray(data.operatingDays)) {
    operatingDays = data.operatingDays;
    safeStorage.setItem('lib_operating_days', JSON.stringify(operatingDays));
  }
  if (data.autoHolidaysClose !== undefined) {
    autoHolidaysClose = (data.autoHolidaysClose === true || data.autoHolidaysClose === 'true');
    safeStorage.setItem('lib_auto_holidays', String(autoHolidaysClose));
  }
  if (data.cycleBaseDate) {
    cycleBaseDate = String(data.cycleBaseDate).trim();
    safeStorage.setItem('lib_cycle_base_date', cycleBaseDate);
  }
  if (data.cycleBaseWeek) {
    cycleBaseWeek = Math.max(1, parseInt(data.cycleBaseWeek, 10) || 1);
    safeStorage.setItem('lib_cycle_base_week', String(cycleBaseWeek));
  }

  if (Array.isArray(data.timeSlots) && data.timeSlots.length > 0) {
    const normalizedSlots = data.timeSlots
      .filter(s => s && typeof s === 'object' && (s.name || s.startTime))
      .map((s, idx) => ({
        id: s.id || `t_${idx + 1}`,
        name: String(s.name || `시간대 ${idx + 1}`).trim(),
        startTime: normalizeTimeStr(s.startTime || ''),
        endTime: normalizeTimeStr(s.endTime || '')
      }))
      .filter(s => s.startTime);

    const isSlotsProtected = (typeof isTimeSlotsProtectedFromSync === 'function')
      ? isTimeSlotsProtectedFromSync(normalizedSlots)
      : (typeof activeEditingSlotId !== 'undefined' && activeEditingSlotId !== null);

    if (normalizedSlots.length > 0 && !isSlotsProtected) {
      timeSlots = normalizedSlots;
      safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
    }
  }

  // 비인증 public 응답(authMode === 'server-token' && members: [])가 기존 관리자 캐시를 덮지 않도록 방어
  if (Array.isArray(data.members)) {
    const isAdminAuthenticatedResponse = !!data.isAdminSession;
    const isNewServerPublicResponse = (data.authMode === 'server-token' && !isAdminAuthenticatedResponse);
    if (!isNewServerPublicResponse) {
      membersData = data.members;
      safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
    } else if (!hasValidAdminToken()) {
      // 비인증 상태에서는 이전 개인정보 명부 캐시를 메모리에 남기지 않음
      membersData = [];
      safeStorage.removeItem('lib_cache_members');
    }
  }

  if (Array.isArray(data.roster)) {
    rosterData = data.roster.map(r => ({ ...r, time: normalizeTimeStr(r.time) }));
    safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
  }

  let hasServerOverrides = false;
  if (data.overrides && typeof data.overrides === 'object') {
    hasServerOverrides = true;
    window._latestServerOverrides = Array.isArray(data.overrides) ? {} : Object.assign({}, data.overrides);
    if (typeof syncPendingOverridesWithServer !== 'function') {
      overrideLog = window._latestServerOverrides;
      safeStorage.setItem('lib_cache_overrides', JSON.stringify(overrideLog));
    }
  }

  if (data.serverTodayKst) {
    serverTodayKst = String(data.serverTodayKst).trim();
  }

  if (data.attendance && typeof data.attendance === 'object') {
    attendanceLog = reconcilePendingAttendanceWithServer(data.attendance, reqGasUrl, reqSeq);
    safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));
  }

  if (hasServerOverrides || (data.attendance && typeof data.attendance === 'object')) {
    if (typeof syncPendingOverridesWithServer === 'function') syncPendingOverridesWithServer(true);
    if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
  }

  if (statusBadge) {
    statusBadge.textContent = '연동 완료 🟢';
    statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700';
  }

  if (typeof renderAllViews === 'function') renderAllViews();
  if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
  if (!silent) {
    showToast('🟢 구글 스프레드시트 원본과 실시간 동기화되었습니다.');
  }
}

function fetchPublicGasData(reqGasUrl, reqSeq, silent) {
  const statusBadge = document.getElementById('sheetConnectionStatusBadge');
  return fetch(`${reqGasUrl}?action=getSystemData`, { cache: 'no-store' })
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(data => {
      applyServerSystemData(data, reqGasUrl, reqSeq, silent);
    })
    .catch(() => {
      if (String(gasApiUrl || '').trim() !== reqGasUrl || reqSeq !== window._gasFetchSeq) return;
      if (statusBadge && !silent) {
        statusBadge.textContent = '연결 대기';
        statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500';
      }
    });
}

function fetchGasData(silent = false) {
  const reqGasUrl = String(gasApiUrl || '').trim();
  if (!reqGasUrl || (typeof isValidGasUrl === 'function' && !isValidGasUrl(reqGasUrl))) {
    return Promise.resolve();
  }

  const reqSeq = (window._gasFetchSeq = (window._gasFetchSeq || 0) + 1);
  const statusBadge = document.getElementById('sheetConnectionStatusBadge');
  if (statusBadge && !silent) {
    statusBadge.textContent = '통신 중...';
    statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 animate-pulse';
  }

  // 유효한 관리자 토큰이 있으면 POST body로 토큰을 전달하여 전체 관리자 데이터 조회 (URL 로그 노출 방지)
  const adminToken = getAdminToken();
  if (adminToken) {
    return postGasJson(
      { action: 'getAdminData', adminToken },
      { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }
    ).then(res => {
      if (String(gasApiUrl || '').trim() !== reqGasUrl || reqSeq !== window._gasFetchSeq) return;

      if (res.ok && res.data) {
        applyServerSystemData(Object.assign({}, res.data, { isAdminSession: true }), reqGasUrl, reqSeq, silent);
        return;
      }

      if (res.data && res.data.code === 'AUTH_REQUIRED') {
        handleAdminAuthExpired(res.data.message);
        return fetchPublicGasData(reqGasUrl, reqSeq, silent);
      }

      // 구버전 Code.gs(v1.19 이하)에서 getAdminData 액션이 없을 경우 공개 GET으로 안전 폴백
      if (res.data && String(res.data.message || '').indexOf('Unknown POST action') !== -1) {
        return fetchPublicGasData(reqGasUrl, reqSeq, silent);
      }

      if (statusBadge && !silent) {
        statusBadge.textContent = '연결 대기';
        statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500';
      }
    });
  }

  return fetchPublicGasData(reqGasUrl, reqSeq, silent);
}

// -------------------------------------------------------------
// 6. 연결 시트 UI, 전용 배포 URL, 백업, 연동 해제 및 URL 전환
// -------------------------------------------------------------
function extractSpreadsheetId(url) {
  if (!url) return '';
  const m = String(url).match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : '';
}

function updateConnectedSheetUI() {
  const card = document.getElementById('connectedSheetCard');
  const link = document.getElementById('connectedSheetLink');
  const nameEl = document.getElementById('connectedSheetName');

  if (card) {
    if (connectedSheetUrl) {
      card.classList.remove('hidden');
      if (link) {
        link.href = /^https:\/\//i.test(String(connectedSheetUrl).trim()) ? String(connectedSheetUrl).trim() : '#';
      }
      if (nameEl) nameEl.textContent = `연결됨: ${orgName || '도서관'} 스프레드시트`;
    } else {
      card.classList.add('hidden');
    }
  }

  updateDedicatedShareUI();
}

function updateDedicatedShareUI() {
  const shareCard = document.getElementById('dedicatedSchoolShareCard');
  const urlInput = document.getElementById('dedicatedShareUrlInput');
  const trimmedUrl = String(gasApiUrl || '').trim();
  if (!shareCard || !urlInput) return;

  if (!trimmedUrl || (typeof isValidGasUrl === 'function' && !isValidGasUrl(trimmedUrl))) {
    urlInput.value = '';
    shareCard.classList.add('hidden');
    return;
  }

  const cleanOrigin = (typeof getAppBaseUrl === 'function' && getAppBaseUrl())
    ? getAppBaseUrl()
    : ((window.location.origin && window.location.origin !== 'null') ? (window.location.origin + window.location.pathname) : '');
  if (!cleanOrigin) return;

  try {
    const base64Gas = btoa(trimmedUrl);
    const fullShareUrl = `${cleanOrigin}?lib=${encodeURIComponent(base64Gas)}`;
    urlInput.value = fullShareUrl;
    shareCard.classList.remove('hidden');
    if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
  } catch (e) {}
}

function downloadCurrentSheetAsExcel() {
  const sId = connectedSheetId || extractSpreadsheetId(connectedSheetUrl);
  if (!sId || !/^[a-zA-Z0-9-_]+$/.test(sId)) {
    showToast('⚠️ 연결된 구글 시트가 없습니다. 먼저 관리자 로그인 및 [1. 구글 시트 연동]을 진행해 주세요.');
    return;
  }
  const exportUrl = `https://docs.google.com/spreadsheets/d/${sId}/export?format=xlsx`;
  const a = document.createElement('a');
  a.href = exportUrl;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.download = `${orgName || '꿈빛도서관'}_봉사단_시트백업.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  showToast(`📥 [${orgName || '꿈빛도서관'}] 전체 스프레드시트 엑셀 백업 다운로드가 시작되었습니다.`);
}

function disconnectCurrentGoogleSheet() {
  if (!gasApiUrl && !connectedSheetUrl) {
    showToast('현재 연결된 구글 시트가 없습니다.');
    return;
  }
  openModal('disconnectModal');
}

function executeDisconnectConfirmed() {
  closeModal('disconnectModal');

  const prevUrl = String(gasApiUrl || '').trim();
  const prevToken = getAdminToken();
  if (prevUrl && prevToken) {
    adminLogoutViaGas(prevUrl, prevToken);
  }
  clearAdminToken();
  clearLegacyStoredPassword();

  // 진행 중인 이전 시트 GET/POST 응답 무효화
  window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;
  window._pendingAttendanceInFlight = {};

  gasApiUrl = '';
  connectedSheetUrl = '';
  connectedSheetId = '';
  safeStorage.removeItem('lib_gas_url');
  safeStorage.removeItem('lib_connected_sheet_url');
  safeStorage.removeItem('lib_connected_sheet_id');
  safeStorage.removeItem('lib_pending_overrides');
  safeStorage.removeItem('lib_pending_attendance');

  if (typeof clearTimeSlotsDirty === 'function') {
    clearTimeSlotsDirty();
  } else {
    window._timeSlotsDirty = false;
    window._timeSlotsDirtyAt = 0;
    window._timeSlotsDirtySig = '';
    safeStorage.removeItem('lib_time_slots_dirty');
  }

  window._latestServerOverrides = null;
  window._sosMemoryGuard = {};
  window._sosCacheMemory = {};
  window._knownSubstitutes = {};
  window._sosBootSyncedOnce = false;
  if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();

  const inEl = document.getElementById('cfgGasUrlInput');
  if (inEl) inEl.value = '';
  const shareInput = document.getElementById('dedicatedShareUrlInput');
  if (shareInput) shareInput.value = '';

  const statusBadge = document.getElementById('sheetConnectionStatusBadge');
  if (statusBadge) {
    statusBadge.textContent = '미연동';
    statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500';
  }

  updateConnectedSheetUI();
  if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
  showToast('🔌 구글 스프레드시트 연동이 해제되었습니다. 원본 시트는 드라이브에 안전하게 보존되었습니다.');
}

function saveGasUrlFromSettings() {
  const inEl = document.getElementById('cfgGasUrlInput');
  const val = inEl ? inEl.value.trim() : '';
  if (!val) {
    showToast('Apps Script 웹 앱 URL을 입력해 주세요.');
    return;
  }
  if (typeof isValidGasUrl === 'function' && !isValidGasUrl(val)) {
    showToast('⚠️ 올바른 Google Apps Script 웹 앱 URL(https://script.google.com/...)을 입력해 주세요.');
    return;
  }

  const normalizeKey = (u) => (typeof normalizeGasUrlKey === 'function')
    ? normalizeGasUrlKey(u)
    : String(u || '').trim().replace(/\/+$/, '');
  const prevActiveUrl = String(gasApiUrl || safeStorage.getItem('lib_gas_url') || '').trim();
  const prevLastUrl = String(safeStorage.getItem('lib_last_gas_url') || '').trim();
  const prevComparable = normalizeKey(prevActiveUrl || prevLastUrl);
  const nextNormalized = normalizeKey(val);
  const isDifferentSchool = !!(prevComparable && prevComparable !== nextNormalized);
  const wasDisconnected = !normalizeKey(prevActiveUrl);

  // 다른 학교로 전환 시 이전 학교의 서버 세션 토큰을 먼저 폐기
  if (isDifferentSchool || wasDisconnected) {
    const prevToken = getAdminToken();
    if (prevActiveUrl && prevToken) adminLogoutViaGas(prevActiveUrl, prevToken);
    clearAdminToken();
    clearLegacyStoredPassword();
  }

  // 진행 중인 이전 시트 응답 무효화
  window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;
  window._pendingAttendanceInFlight = {};

  if (typeof clearTimeSlotsDirty === 'function') {
    clearTimeSlotsDirty();
  } else {
    window._timeSlotsDirty = false;
    window._timeSlotsDirtyAt = 0;
    window._timeSlotsDirtySig = '';
    safeStorage.removeItem('lib_time_slots_dirty');
  }

  if (isDifferentSchool) {
    if (typeof resetSchoolContextForSwitch === 'function') resetSchoolContextForSwitch();
    else if (typeof clearPendingSyncQueues === 'function') clearPendingSyncQueues();
  } else if (wasDisconnected && typeof clearPendingSyncQueues === 'function') {
    clearPendingSyncQueues();
  }

  gasApiUrl = val;
  safeStorage.setItem('lib_gas_url', gasApiUrl);
  safeStorage.setItem('lib_last_gas_url', gasApiUrl);
  if (inEl) inEl.value = gasApiUrl;
  if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();

  if (isDifferentSchool) {
    if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'admin' && typeof showTab === 'function') {
      showTab('today', false);
    }
    if (typeof renderAllViews === 'function') renderAllViews();
    showToast('🔄 다른 학교 시트가 연결되어 이전 캐시·대기 큐·세션을 초기화했습니다.');
  }

  fetchGasData(false);
}

// -------------------------------------------------------------
// 7. 엑셀/명부/순번/탭구성 동기화 (실제 JSON 성공 여부 검증)
// -------------------------------------------------------------
function syncExcelBatchToGas(members, roster) {
  if (!String(gasApiUrl || '').trim()) return Promise.resolve({ ok: false, data: null });
  showToast('⏳ 구글 시트로 엑셀 데이터를 일괄 전송 중입니다...');

  return postGasJson({
    action: 'saveExcelBatch',
    slotCapacity: slotCapacity,
    members: Array.isArray(members) ? members : [],
    roster: Array.isArray(roster) ? roster : []
  }).then(res => {
    if (res.ok) {
      if (res.data && res.data.slotCapacity) {
        slotCapacity = Math.max(1, parseInt(res.data.slotCapacity, 10) || slotCapacity);
        safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
      }
      showToast('🟢 구글 시트 [봉사자 정보]·[봉사자 순번] 및 정원 설정이 안전하게 반영되었습니다!');
      fetchGasData(true);
    } else if (!(res.data && res.data.code === 'AUTH_REQUIRED')) {
      showToast(`⚠️ 엑셀 시트 반영 실패: ${(res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
    }
    return res;
  });
}

function syncMembersToGas(mList) {
  return postGasAction({ action: 'saveMembers', members: Array.isArray(mList) ? mList : [] });
}

function syncRosterToGas(rList) {
  return postGasAction({
    action: 'saveRoster',
    slotCapacity: slotCapacity,
    roster: Array.isArray(rList) ? rList : []
  }).then(res => {
    if (res.ok && res.data && res.data.slotCapacity) {
      slotCapacity = Math.max(1, parseInt(res.data.slotCapacity, 10) || slotCapacity);
      safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
    }
    return res;
  });
}

function triggerSetupSheetsFromUI() {
  if (!String(gasApiUrl || '').trim()) {
    showToast('먼저 Apps Script 웹 앱 URL을 등록해 주세요.');
    return Promise.resolve({ ok: false, data: null });
  }
  showToast('⏳ 표준 5대 탭 자동 구성을 진행 중입니다...');
  return postGasJson({ action: 'setupStandardSheets', slotCapacity: slotCapacity }).then(res => {
    if (res.ok) {
      showToast('🎉 표준 5대 탭 구성이 완료되었습니다.');
      fetchGasData(true);
    } else if (!(res.data && res.data.code === 'AUTH_REQUIRED')) {
      showToast(`⚠️ 탭 구성 실패: ${(res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
    }
    return res;
  });
}

// -------------------------------------------------------------
// 8. Google Apps Script 백엔드 코드(v2.0 서버 인증 전환) 생성기
// -------------------------------------------------------------
function buildGasBackendCode() {
  return [
    "// =============================================================",
    "// 꿈빛 (Ggumbit) v2.0 보안 전환 Google Apps Script 백엔드 (Code.gs)",
    "// [주요 변경] 1) 서버 세션 토큰 인증(B5 비밀번호·전체 연락처 비노출)",
    "//            2) 엑셀/순번 저장 시 B9(slotCapacity) 자동 갱신",
    "//            3) 개인 대타 선착순(applySubstitute) LockService 보호",
    "//            4) saveTimeSlots 분리 (saveSystemConfig는 B3:B5 미침범)",
    "//            5) resetNewSemester clearContent 교체 (틀고정 예외 방지)",
    "//            6) 출석 기록 수정시각(updatedAtMs) 및 이름/날짜 충돌 방지",
    "// [교체 안내] 기존 시트 백업 후 새 배포(액세스: 모든 사용자)로 반영하세요.",
    "//            (비밀번호 분실 시 시트 '시스템 설정' 탭 B5에서 직접 확인/수정)",
    "// =============================================================",
    "",
    "var TZ = 'Asia/Seoul';",
    "var SHEET_CONFIG = '시스템 설정';",
    "var SHEET_MEMBERS = '봉사자 정보';",
    "var SHEET_ROSTER = '봉사자 순번';",
    "var SHEET_OVERRIDES = '대타 및 긴급구인';",
    "var SHEET_ATTENDANCE = '출석 기록';",
    "",
    "var TOKEN_TTL_SEC = 21600;       // 6시간 (Apps Script CacheService 최대치)",
    "var LOGIN_MAX_FAILS = 10;        // 연속 실패 허용 횟수",
    "var LOGIN_LOCK_SEC = 300;        // 잠금 시간 (5분)",
    "var OPEN_SUB_STATUSES = ['REQUESTED', 'PENDING', 'OPEN', 'WAITING', 'SUB_OPEN'];",
    "",
    "function testSystem() {",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  ensureStandardSheets_(2);",
    "  Logger.log('꿈빛 v2.0 백엔드 권한 승인 및 표준 5대 탭 점검 완료: ' + ss.getName());",
    "}",
    "",
    "// 공개 조회 전용: 비밀번호(B5)·관리자 아이디(B4)·연락처·시트 ID/URL 비노출",
    "function doGet(e) {",
    "  try {",
    "    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'getSystemData';",
    "    if (action === 'getSystemData') {",
    "      return jsonResponse_(buildSystemData_(false));",
    "    }",
    "    return jsonResponse_({ status: 'error', code: 'UNKNOWN_ACTION', message: 'Unknown GET action: ' + action });",
    "  } catch (err) {",
    "    return jsonResponse_({ status: 'error', code: 'SERVER_ERROR', message: String(err && err.message || err) });",
    "  }",
    "}",
    "",
    "function doPost(e) {",
    "  var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';",
    "  var body;",
    "  try {",
    "    body = JSON.parse(raw);",
    "  } catch (parseErr) {",
    "    return jsonResponse_({ status: 'error', code: 'INVALID_JSON', message: '요청 데이터 형식이 올바르지 않습니다.' });",
    "  }",
    "",
    "  var action = String((body && body.action) || '').trim();",
    "  var token = String((body && body.adminToken) || '').trim();",
    "",
    "  // 읽기·세션 확인 전용 액션은 쓰기 락 경합을 피하기 위해 LockService 외부에서 즉시 처리",
    "  try {",
    "    if (action === 'verifyAdminToken') {",
    "      var vInfo = verifyAdminToken_(token);",
    "      if (!vInfo) return authRequiredResponse_();",
    "      return jsonResponse_({ status: 'success', valid: true, adminId: vInfo.id, adminName: vInfo.name });",
    "    }",
    "    if (action === 'adminLogout') {",
    "      revokeAdminToken_(token);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'getAdminData') {",
    "      if (!verifyAdminToken_(token)) return authRequiredResponse_();",
    "      return jsonResponse_(buildSystemData_(true));",
    "    }",
    "  } catch (readErr) {",
    "    return jsonResponse_({ status: 'error', code: 'SERVER_ERROR', message: String(readErr && readErr.message || readErr) });",
    "  }",
    "",
    "  // 쓰기·로그인·선착순 액션은 ScriptLock으로 원자성 보장",
    "  var lock = LockService.getScriptLock();",
    "  if (!lock.tryLock(10000)) {",
    "    return jsonResponse_({ status: 'error', code: 'LOCK_BUSY', message: '요청이 몰려 있습니다. 잠시 후 다시 시도해 주세요.' });",
    "  }",
    "",
    "  try {",
    "    var cap = Math.max(1, parseInt(body.slotCapacity, 10) || 2);",
    "",
    "    if (action === 'adminLogin') {",
    "      return jsonResponse_(handleAdminLogin_(body.id, body.password));",
    "    }",
    "",
    "    // 서버에서 토큰만으로 관리자 여부 판별 (클라이언트 body.isAdmin 완전 무시)",
    "    var isAdmin = !!verifyAdminToken_(token);",
    "",
    "    // 1) 관리자 전용 액션 (인증 필수)",
    "    if (action === 'setupStandardSheets') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      ensureStandardSheets_(cap);",
    "      return jsonResponse_({ status: 'success', message: '표준 탭 구성 완료' });",
    "    }",
    "    if (action === 'saveSystemConfig') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      saveSystemConfig_(body);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveTimeSlots') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      saveTimeSlots_(body.timeSlots);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveAdminAccount') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      return jsonResponse_(saveAdminAccount_(body));",
    "    }",
    "    if (action === 'saveExcelBatch') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      ensureStandardSheets_(cap);",
    "      var batchCap = cap;",
    "      if (Array.isArray(body.members)) replaceMembers_(body.members);",
    "      if (Array.isArray(body.roster)) {",
    "        batchCap = replaceRoster_(body.roster, cap);",
    "        expandConfigSlotCapacity_(batchCap);",
    "      }",
    "      return jsonResponse_({ status: 'success', slotCapacity: batchCap });",
    "    }",
    "    if (action === 'saveMembers') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      ensureStandardSheets_(cap);",
    "      replaceMembers_(Array.isArray(body.members) ? body.members : []);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveRoster') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      ensureStandardSheets_(cap);",
    "      var rosterCap = replaceRoster_(Array.isArray(body.roster) ? body.roster : [], cap);",
    "      expandConfigSlotCapacity_(rosterCap);",
    "      return jsonResponse_({ status: 'success', slotCapacity: rosterCap });",
    "    }",
    "    if (action === 'createMonthlySheet') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      return jsonResponse_(createMonthlySheet_(body));",
    "    }",
    "    if (action === 'resetNewSemester') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      resetNewSemester_(cap);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'requestSOS') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      setOverride_(body.slotKey, { status: 'SOS_OPEN', requester: body.origWorker || '공석', substitute: '', reason: '긴급 구인' });",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'cancelSOS') {",
    "      if (!isAdmin) return authRequiredResponse_();",
    "      setOverride_(body.slotKey, { status: 'RESET' });",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "",
    "    // 2) 봉사자 / 혼합 액션 (권한별 엄격 검증)",
    "    if (action === 'applySOS') {",
    "      return jsonResponse_(applySos_(body.slotKey, body.applicantName));",
    "    }",
    "    if (action === 'applySubstitute') {",
    "      return jsonResponse_(applySubstitute_(body.slotKey, body.applicantName));",
    "    }",
    "    if (action === 'requestSubstitute') {",
    "      return jsonResponse_(requestSubstitute_(body.slotKey, body.requester, body.reason));",
    "    }",
    "    if (action === 'cancelSubstitute') {",
    "      return jsonResponse_(cancelSubstitute_(body.slotKey, body.requesterName, isAdmin));",
    "    }",
    "    if (action === 'setOverride') {",
    "      return jsonResponse_(handleSetOverrideGuarded_(body.slotKey, body.data || {}, isAdmin));",
    "    }",
    "    if (action === 'saveAttendanceCheck') {",
    "      return jsonResponse_(saveAttendance_(body, isAdmin));",
    "    }",
    "",
    "    return jsonResponse_({ status: 'error', code: 'UNKNOWN_ACTION', message: 'Unknown POST action: ' + action });",
    "  } catch (err) {",
    "    return jsonResponse_({ status: 'error', code: 'SERVER_ERROR', message: String(err && err.message || err) });",
    "  } finally {",
    "    lock.releaseLock();",
    "  }",
    "}",
    "",
    "// --- 응답 / 보안 / 시간 유틸리티 ---",
    "function jsonResponse_(obj) {",
    "  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);",
    "}",
    "",
    "function authRequiredResponse_() {",
    "  return jsonResponse_({ status: 'error', code: 'AUTH_REQUIRED', message: '관리자 인증이 필요합니다. 다시 로그인해 주세요.' });",
    "}",
    "",
    "function sha256Hex_(str) {",
    "  var bytes = Utilities.computeDigest(",
    "    Utilities.DigestAlgorithm.SHA_256,",
    "    String(str === null || str === undefined ? '' : str),",
    "    Utilities.Charset.UTF_8",
    "  );",
    "  var out = [];",
    "  for (var i = 0; i < bytes.length; i++) {",
    "    var v = (bytes[i] < 0 ? bytes[i] + 256 : bytes[i]).toString(16);",
    "    out.push(v.length === 1 ? '0' + v : v);",
    "  }",
    "  return out.join('');",
    "}",
    "",
    "function constantTimeEqual_(a, b) {",
    "  var ha = sha256Hex_(a);",
    "  var hb = sha256Hex_(b);",
    "  var diff = ha.length ^ hb.length;",
    "  for (var i = 0; i < ha.length && i < hb.length; i++) {",
    "    diff |= (ha.charCodeAt(i) ^ hb.charCodeAt(i));",
    "  }",
    "  return diff === 0;",
    "}",
    "",
    "function getTokenVersion_() {",
    "  var props = PropertiesService.getScriptProperties();",
    "  return String(props.getProperty('ADMIN_TOKEN_VERSION') || '1');",
    "}",
    "",
    "function bumpTokenVersion_() {",
    "  var props = PropertiesService.getScriptProperties();",
    "  var next = (parseInt(props.getProperty('ADMIN_TOKEN_VERSION') || '1', 10) || 1) + 1;",
    "  props.setProperty('ADMIN_TOKEN_VERSION', String(next));",
    "  return String(next);",
    "}",
    "",
    "function issueAdminToken_(adminId, adminName) {",
    "  var rawToken = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');",
    "  var hashKey = 'adm_tok_' + sha256Hex_(rawToken);",
    "  var payload = JSON.stringify({",
    "    v: getTokenVersion_(),",
    "    id: String(adminId || 'admin'),",
    "    name: String(adminName || '사서교사'),",
    "    exp: Date.now() + TOKEN_TTL_SEC * 1000",
    "  });",
    "  CacheService.getScriptCache().put(hashKey, payload, TOKEN_TTL_SEC);",
    "  return { token: rawToken, expiresInSec: TOKEN_TTL_SEC };",
    "}",
    "",
    "function verifyAdminToken_(rawToken) {",
    "  var clean = String(rawToken || '').trim();",
    "  if (!clean || clean.length < 32) return null;",
    "  var raw = CacheService.getScriptCache().get('adm_tok_' + sha256Hex_(clean));",
    "  if (!raw) return null;",
    "  try {",
    "    var info = JSON.parse(raw);",
    "    if (!info || String(info.v) !== getTokenVersion_()) return null;",
    "    if (info.exp && Date.now() >= Number(info.exp)) return null;",
    "    return info;",
    "  } catch (e) {",
    "    return null;",
    "  }",
    "}",
    "",
    "function revokeAdminToken_(rawToken) {",
    "  var clean = String(rawToken || '').trim();",
    "  if (!clean) return;",
    "  CacheService.getScriptCache().remove('adm_tok_' + sha256Hex_(clean));",
    "}",
    "",
    "function handleAdminLogin_(inputId, inputPw) {",
    "  var cache = CacheService.getScriptCache();",
    "  var now = Date.now();",
    "  var lockUntil = Number(cache.get('adm_lock_until') || 0);",
    "  if (lockUntil > now) {",
    "    var remainSec = Math.ceil((lockUntil - now) / 1000);",
    "    return { status: 'error', code: 'LOGIN_LOCKED', message: '로그인 시도가 너무 많습니다. ' + remainSec + '초 후 다시 시도해 주세요.' };",
    "  }",
    "",
    "  ensureStandardSheets_(2);",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  var cfgSh = ss.getSheetByName(SHEET_CONFIG);",
    "  var vals = cfgSh.getRange('B2:B5').getValues();",
    "  var sheetName = String(vals[1][0] || '사서교사').trim();",
    "  var sheetId = String(vals[2][0] || 'admin').trim();",
    "  var sheetPw = String(vals[3][0] || 'admin1234').trim();",
    "",
    "  var candId = String(inputId || '').trim();",
    "  var candPw = String(inputPw || '').trim();",
    "  var idOk = constantTimeEqual_(candId, sheetId);",
    "  var pwOk = constantTimeEqual_(candPw, sheetPw);",
    "",
    "  if (!idOk || !pwOk) {",
    "    var fails = (parseInt(cache.get('adm_fail_cnt') || '0', 10) || 0) + 1;",
    "    if (fails >= LOGIN_MAX_FAILS) {",
    "      cache.put('adm_lock_until', String(now + LOGIN_LOCK_SEC * 1000), LOGIN_LOCK_SEC);",
    "      cache.remove('adm_fail_cnt');",
    "      return { status: 'error', code: 'LOGIN_LOCKED', message: '로그인 연속 실패로 5분간 잠금되었습니다. 시트 B4/B5를 확인해 주세요.' };",
    "    }",
    "    cache.put('adm_fail_cnt', String(fails), LOGIN_LOCK_SEC);",
    "    return { status: 'error', code: 'LOGIN_FAILED', message: '아이디 또는 비밀번호가 올바르지 않습니다. (' + fails + '/' + LOGIN_MAX_FAILS + ')' };",
    "  }",
    "",
    "  cache.remove('adm_fail_cnt');",
    "  cache.remove('adm_lock_until');",
    "  var issued = issueAdminToken_(sheetId, sheetName);",
    "  return {",
    "    status: 'success',",
    "    adminToken: issued.token,",
    "    expiresInSec: issued.expiresInSec,",
    "    adminName: sheetName,",
    "    adminId: sheetId,",
    "    mustChangeDefaultPassword: (sheetPw === 'admin1234'),",
    "    spreadsheetUrl: ss.getUrl(),",
    "    spreadsheetId: ss.getId()",
    "  };",
    "}",
    "",
    "function normalizeTimeStr_(val) {",
    "  if (val instanceof Date && !isNaN(val.getTime())) {",
    "    return Utilities.formatDate(val, TZ, 'HH:mm');",
    "  }",
    "  var s = String(val === null || val === undefined ? '' : val).trim();",
    "  var m = s.match(/(\\d{1,2}):(\\d{2})/);",
    "  if (m) return ('0' + m[1]).slice(-2) + ':' + m[2];",
    "  return s;",
    "}",
    "",
    "function formatDateCell_(val) {",
    "  if (val instanceof Date && !isNaN(val.getTime())) {",
    "    return Utilities.formatDate(val, TZ, 'yyyy-MM-dd');",
    "  }",
    "  return String(val === null || val === undefined ? '' : val).trim();",
    "}",
    "",
    "function parseUpdatedAtMs_(val) {",
    "  if (val instanceof Date && !isNaN(val.getTime())) return val.getTime();",
    "  var s = String(val === null || val === undefined ? '' : val).trim();",
    "  if (!s) return 0;",
    "  try {",
    "    var d = Utilities.parseDate(s, TZ, 'yyyy-MM-dd HH:mm:ss');",
    "    return d ? d.getTime() : 0;",
    "  } catch (e) {",
    "    var t = Date.parse(s);",
    "    return isNaN(t) ? 0 : t;",
    "  }",
    "}",
    "",
    "function getOrCreateSheet_(name, headers) {",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  var sh = ss.getSheetByName(name);",
    "  if (!sh) {",
    "    sh = ss.insertSheet(name);",
    "    if (headers && headers.length > 0) {",
    "      sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#f1f5f9');",
    "    }",
    "  }",
    "  return sh;",
    "}",
    "",
    "function ensureStandardSheets_(slotCapacity) {",
    "  var cap = Math.max(1, parseInt(slotCapacity, 10) || 2);",
    "  var cfgSh = getOrCreateSheet_(SHEET_CONFIG, ['항목', '값', '설명']);",
    "  if (cfgSh.getLastRow() < 2) {",
    "    var defaultSlots = JSON.stringify([",
    "      { id: 't_1', name: '오전 1차', startTime: '08:30', endTime: '10:30' },",
    "      { id: 't_2', name: '오전 2차', startTime: '10:30', endTime: '12:30' }",
    "    ]);",
    "    cfgSh.getRange('B2:B12').setNumberFormat('@');",
    "    cfgSh.getRange(2, 1, 11, 3).setValues([",
    "      ['도서관명', '꿈빛도서관', '기관 표시 이름'],",
    "      ['관리자 성함', '사서교사', 'B3 (앱 양방향 동기화)'],",
    "      ['관리자 아이디', 'admin', 'B4 (앱 양방향 동기화)'],",
    "      ['관리자 비밀번호', 'admin1234', 'B5 (서버 전용 검증·분실 시 직접 수정)'],",
    "      ['운영 주기', '2주', '1주 / 2주 / 1달'],",
    "      ['기준일', '2026-03-02', 'YYYY-MM-DD'],",
    "      ['기준 주차', '1', '1~4'],",
    "      ['슬롯 정원', String(cap), '회당 봉사위원 수'],",
    "      ['운영 요일', '월,화,수,목,금', '쉼표 구분'],",
    "      ['공휴일 자동휴관', 'true', 'true / false'],",
    "      ['운영 시간대(JSON)', defaultSlots, '앱 시간대 빌더 동기화']",
    "    ]);",
    "  }",
    "  getOrCreateSheet_(SHEET_MEMBERS, ['순번', '이름', '연락처']);",
    "  var rHeaders = ['순번', '주차', '요일', '시간대'];",
    "  for (var i = 1; i <= cap; i++) rHeaders.push('봉사위원 ' + i);",
    "  getOrCreateSheet_(SHEET_ROSTER, rHeaders);",
    "  getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  getOrCreateSheet_(SHEET_ATTENDANCE, ['슬롯키', '일자', '시간', '역할', '성함', '출석상태', '수정시각']);",
    "}",
    "",
    "function expandConfigSlotCapacity_(detectedCap) {",
    "  var cap = Math.max(1, parseInt(detectedCap, 10) || 1);",
    "  var cfgSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);",
    "  if (!cfgSh) return;",
    "  var currentCap = parseInt(cfgSh.getRange('B9').getValue(), 10) || 2;",
    "  if (cap > currentCap) {",
    "    cfgSh.getRange('B9').setNumberFormat('@').setValue(String(cap));",
    "  }",
    "}",
    "",
    "function buildSystemData_(isAdmin) {",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  ensureStandardSheets_(2);",
    "  var cfgSh = ss.getSheetByName(SHEET_CONFIG);",
    "  var vals = cfgSh.getRange('B2:B12').getValues();",
    "  var opRaw = String(vals[8][0] || '월,화,수,목,금');",
    "  var opDays = opRaw.split(',').map(function (d) { return d.trim(); }).filter(Boolean);",
    "  var parsedSlots = [];",
    "  try { parsedSlots = JSON.parse(String(vals[10][0] || '[]')); } catch (err) { parsedSlots = []; }",
    "  if (!Array.isArray(parsedSlots)) parsedSlots = [];",
    "  parsedSlots = parsedSlots.filter(function (s) { return s && s.startTime; }).map(function (s, idx) {",
    "    return {",
    "      id: s.id || ('t_' + (idx + 1)),",
    "      name: String(s.name || ('시간대 ' + (idx + 1))).trim(),",
    "      startTime: normalizeTimeStr_(s.startTime),",
    "      endTime: normalizeTimeStr_(s.endTime || '')",
    "    };",
    "  });",
    "",
    "  // 연락처 포함 전체 명부는 관리자 인증 시에만 반환",
    "  var members = [];",
    "  if (isAdmin) {",
    "    var memSh = ss.getSheetByName(SHEET_MEMBERS);",
    "    if (memSh.getLastRow() >= 2) {",
    "      var mRows = memSh.getRange(2, 1, memSh.getLastRow() - 1, 3).getValues();",
    "      for (var mi = 0; mi < mRows.length; mi++) {",
    "        var mName = String(mRows[mi][1] || '').trim();",
    "        if (!mName) continue;",
    "        members.push({ id: Number(mRows[mi][0]) || (mi + 1), name: mName, phone: String(mRows[mi][2] || '').trim() });",
    "      }",
    "    }",
    "  }",
    "",
    "  var rosSh = ss.getSheetByName(SHEET_ROSTER);",
    "  var roster = [];",
    "  if (rosSh.getLastRow() >= 2 && rosSh.getLastColumn() >= 5) {",
    "    var rCols = Math.max(5, rosSh.getLastColumn());",
    "    var rRows = rosSh.getRange(2, 1, rosSh.getLastRow() - 1, rCols).getValues();",
    "    for (var ri = 0; ri < rRows.length; ri++) {",
    "      var row = rRows[ri];",
    "      var wMatch = String(row[1] || '').match(/\\d+/);",
    "      var timeStr = normalizeTimeStr_(row[3]);",
    "      if (!timeStr) continue;",
    "      var rec = { id: Number(row[0]) || (ri + 1), week: wMatch ? parseInt(wMatch[0], 10) : 1, day: String(row[2] || '').trim(), time: timeStr };",
    "      for (var c = 4; c < rCols; c++) {",
    "        var roleIdx = c - 3;",
    "        var wName = String(row[c] || '').trim();",
    "        rec['name' + roleIdx] = (wName === '공석') ? '' : wName;",
    "      }",
    "      roster.push(rec);",
    "    }",
    "  }",
    "",
    "  var ovSh = ss.getSheetByName(SHEET_OVERRIDES);",
    "  var overrides = {};",
    "  if (ovSh.getLastRow() >= 2) {",
    "    var oRows = ovSh.getRange(2, 1, ovSh.getLastRow() - 1, 6).getValues();",
    "    for (var oi = 0; oi < oRows.length; oi++) {",
    "      var oKey = String(oRows[oi][0] || '').trim();",
    "      var oSt = String(oRows[oi][1] || '').trim();",
    "      if (!oKey || !oSt) continue;",
    "      overrides[oKey] = {",
    "        status: oSt,",
    "        requester: String(oRows[oi][2] || '').trim(),",
    "        substitute: String(oRows[oi][3] || '').trim(),",
    "        reason: String(oRows[oi][4] || '').trim()",
    "      };",
    "    }",
    "  }",
    "",
    "  var attSh = ss.getSheetByName(SHEET_ATTENDANCE);",
    "  var attendance = {};",
    "  if (attSh.getLastRow() >= 2) {",
    "    var aRows = attSh.getRange(2, 1, attSh.getLastRow() - 1, 7).getValues();",
    "    for (var ai = 0; ai < aRows.length; ai++) {",
    "      var aKey = String(aRows[ai][0] || '').trim();",
    "      if (!aKey) continue;",
    "      var aDate = formatDateCell_(aRows[ai][1]);",
    "      var aTime = normalizeTimeStr_(aRows[ai][2]);",
    "      var aRole = String(aRows[ai][3] || '1').trim();",
    "      var aName = String(aRows[ai][4] || '').trim();",
    "      var aStatus = String(aRows[ai][5] || 'X').trim().toUpperCase() === 'O' ? 'O' : 'X';",
    "      var aUpdatedAtMs = parseUpdatedAtMs_(aRows[ai][6]);",
    "      var aRec = { slotKey: aKey, date: aDate, time: aTime, roleIdx: aRole, name: aName, status: aStatus, updatedAtMs: aUpdatedAtMs };",
    "      attendance[aKey] = aRec;",
    "      if (aName && aName !== '공석' && aDate && aTime) {",
    "        attendance[aDate + '_' + aTime + '_' + aName] = aRec;",
    "      }",
    "    }",
    "  }",
    "",
    "  return {",
    "    status: 'success',",
    "    authMode: 'server-token',",
    "    spreadsheetUrl: isAdmin ? ss.getUrl() : '',",
    "    spreadsheetId: isAdmin ? ss.getId() : '',",
    "    serverTodayKst: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'),",
    "    libraryName: String(vals[0][0] || '꿈빛도서관').trim(),",
    "    adminName: String(vals[1][0] || '사서교사').trim(),",
    "    adminId: isAdmin ? String(vals[2][0] || 'admin').trim() : '',",
    "    cycleType: String(vals[4][0] || '2주').trim(),",
    "    cycleBaseDate: formatDateCell_(vals[5][0]) || '2026-03-02',",
    "    cycleBaseWeek: parseInt(vals[6][0], 10) || 1,",
    "    slotCapacity: parseInt(vals[7][0], 10) || 2,",
    "    operatingDays: opDays.length ? opDays : ['월', '화', '수', '목', '금'],",
    "    autoHolidaysClose: String(vals[9][0]).toLowerCase() !== 'false',",
    "    timeSlots: parsedSlots,",
    "    members: members,",
    "    roster: roster,",
    "    overrides: overrides,",
    "    attendance: attendance",
    "  };",
    "}",
    "",
    "// 운영 설정만 선택적으로 갱신 (B3:B5 관리자 계정/비밀번호는 절대 건드리지 않음)",
    "function saveSystemConfig_(body) {",
    "  ensureStandardSheets_(body.slotCapacity || 2);",
    "  var cfgSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);",
    "  if (body.libraryName !== undefined && String(body.libraryName).trim() !== '') {",
    "    cfgSh.getRange('B2').setNumberFormat('@').setValue(String(body.libraryName).trim());",
    "  }",
    "  if (body.cycleType !== undefined) {",
    "    var ct = String(body.cycleType).trim();",
    "    if (ct === '1주' || ct === '2주' || ct === '1달') cfgSh.getRange('B6').setNumberFormat('@').setValue(ct);",
    "  }",
    "  if (body.cycleBaseDate !== undefined) {",
    "    var bd = String(body.cycleBaseDate).trim();",
    "    if (/^\\d{4}-\\d{2}-\\d{2}$/.test(bd)) cfgSh.getRange('B7').setNumberFormat('@').setValue(bd);",
    "  }",
    "  if (body.cycleBaseWeek !== undefined) {",
    "    var bw = Math.min(4, Math.max(1, parseInt(body.cycleBaseWeek, 10) || 1));",
    "    cfgSh.getRange('B8').setNumberFormat('@').setValue(String(bw));",
    "  }",
    "  if (body.slotCapacity !== undefined) {",
    "    var sc = Math.min(20, Math.max(1, parseInt(body.slotCapacity, 10) || 2));",
    "    cfgSh.getRange('B9').setNumberFormat('@').setValue(String(sc));",
    "  }",
    "  if (Array.isArray(body.operatingDays)) {",
    "    cfgSh.getRange('B10').setNumberFormat('@').setValue(body.operatingDays.join(','));",
    "  }",
    "  if (body.autoHolidaysClose !== undefined) {",
    "    cfgSh.getRange('B11').setNumberFormat('@').setValue(body.autoHolidaysClose ? 'true' : 'false');",
    "  }",
    "  if (Array.isArray(body.timeSlots)) {",
    "    saveTimeSlots_(body.timeSlots);",
    "  }",
    "}",
    "",
    "// 운영 시간대(B12) 단독 갱신",
    "function saveTimeSlots_(rawSlots) {",
    "  if (!Array.isArray(rawSlots) || rawSlots.length === 0) return;",
    "  var cleaned = rawSlots.filter(function (s) { return s && (s.name || s.startTime); }).map(function (s, idx) {",
    "    return {",
    "      id: String(s.id || ('t_' + (idx + 1))),",
    "      name: String(s.name || ('시간대 ' + (idx + 1))).trim(),",
    "      startTime: normalizeTimeStr_(s.startTime || ''),",
    "      endTime: normalizeTimeStr_(s.endTime || '')",
    "    };",
    "  }).filter(function (s) { return !!s.startTime; });",
    "  if (cleaned.length === 0) return;",
    "  ensureStandardSheets_(2);",
    "  var cfgSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);",
    "  cfgSh.getRange('B12').setNumberFormat('@').setValue(JSON.stringify(cleaned));",
    "}",
    "",
    "// 관리자 계정 변경 (아이디/비밀번호 변경 시 기존 토큰 전체 무효화 및 새 토큰 재발급)",
    "function saveAdminAccount_(body) {",
    "  ensureStandardSheets_(2);",
    "  var cfgSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);",
    "  cfgSh.getRange('B2:B5').setNumberFormat('@');",
    "  if (body.libraryName !== undefined && String(body.libraryName).trim() !== '') {",
    "    cfgSh.getRange('B2').setValue(String(body.libraryName).trim());",
    "  }",
    "  if (body.adminName !== undefined && String(body.adminName).trim() !== '') {",
    "    cfgSh.getRange('B3').setValue(String(body.adminName).trim());",
    "  }",
    "  var curId = String(cfgSh.getRange('B4').getValue() || 'admin').trim();",
    "  var nextId = curId;",
    "  var credsChanged = false;",
    "  if (body.adminId !== undefined && String(body.adminId).trim() !== '') {",
    "    nextId = String(body.adminId).trim();",
    "    if (nextId !== curId) {",
    "      cfgSh.getRange('B4').setValue(nextId);",
    "      credsChanged = true;",
    "    }",
    "  }",
    "  if (body.adminPassword !== undefined && String(body.adminPassword).trim() !== '') {",
    "    var nextPw = String(body.adminPassword).trim();",
    "    if (nextPw.length < 4) {",
    "      return { status: 'error', code: 'WEAK_PASSWORD', message: '비밀번호는 최소 4자 이상으로 입력해 주세요.' };",
    "    }",
    "    cfgSh.getRange('B5').setValue(nextPw);",
    "    credsChanged = true;",
    "  }",
    "  var outName = String(cfgSh.getRange('B3').getValue() || '사서교사').trim();",
    "  var res = { status: 'success', adminName: outName, adminId: nextId, credentialsChanged: credsChanged };",
    "  if (credsChanged) {",
    "    bumpTokenVersion_();",
    "    var issued = issueAdminToken_(nextId, outName);",
    "    res.adminToken = issued.token;",
    "    res.expiresInSec = issued.expiresInSec;",
    "  }",
    "  return res;",
    "}",
    "",
    "function replaceMembers_(members) {",
    "  var sh = getOrCreateSheet_(SHEET_MEMBERS, ['순번', '이름', '연락처']);",
    "  sh.clearContents();",
    "  sh.getRange(1, 1, 1, 3).setValues([['순번', '이름', '연락처']]).setFontWeight('bold').setBackground('#f1f5f9');",
    "  var rows = [];",
    "  for (var i = 0; i < members.length; i++) {",
    "    var m = members[i];",
    "    if (!m || !String(m.name || '').trim()) continue;",
    "    rows.push([Number(m.id) || (rows.length + 1), String(m.name).trim(), String(m.phone || '').trim()]);",
    "  }",
    "  if (rows.length > 0) {",
    "    sh.getRange(2, 3, rows.length, 1).setNumberFormat('@');",
    "    sh.getRange(2, 1, rows.length, 3).setValues(rows);",
    "  }",
    "}",
    "",
    "function replaceRoster_(roster, slotCapacity) {",
    "  var cap = Math.max(1, parseInt(slotCapacity, 10) || 2);",
    "  for (var ri = 0; ri < roster.length; ri++) {",
    "    var obj = roster[ri] || {};",
    "    Object.keys(obj).forEach(function (k) {",
    "      var m = k.match(/^name(\\d+)$/);",
    "      if (m) {",
    "        var idx = parseInt(m[1], 10);",
    "        var val = String(obj[k] || '').trim();",
    "        if (idx > cap && val) cap = idx;",
    "      }",
    "    });",
    "  }",
    "  var headers = ['순번', '주차', '요일', '시간대'];",
    "  for (var c = 1; c <= cap; c++) headers.push('봉사위원 ' + c);",
    "  var sh = getOrCreateSheet_(SHEET_ROSTER, headers);",
    "  sh.clearContents();",
    "  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold').setBackground('#f1f5f9');",
    "  var rows = [];",
    "  for (var i = 0; i < roster.length; i++) {",
    "    var r = roster[i];",
    "    if (!r) continue;",
    "    var line = [Number(r.id) || (rows.length + 1), Number(r.week) || 1, String(r.day || '').trim(), normalizeTimeStr_(r.time || '')];",
    "    for (var role = 1; role <= cap; role++) line.push(String(r['name' + role] || '').trim());",
    "    rows.push(line);",
    "  }",
    "  if (rows.length > 0) {",
    "    sh.getRange(2, 4, rows.length, 1).setNumberFormat('@');",
    "    sh.getRange(2, 1, rows.length, headers.length).setValues(rows);",
    "  }",
    "  return cap;",
    "}",
    "",
    "function findRowByKey_(sh, slotKey) {",
    "  var last = sh.getLastRow();",
    "  if (last < 2) return -1;",
    "  var keys = sh.getRange(2, 1, last - 1, 1).getValues();",
    "  for (var i = 0; i < keys.length; i++) {",
    "    if (String(keys[i][0] || '').trim() === slotKey) return i + 2;",
    "  }",
    "  return -1;",
    "}",
    "",
    "function setOverride_(slotKey, data) {",
    "  var sk = String(slotKey || '').trim();",
    "  if (!sk) return;",
    "  var sh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  var st = String((data && data.status) || '').trim();",
    "  var stUp = st.toUpperCase();",
    "  if (!st || stUp === 'RESET' || stUp === 'CANCELLED') {",
    "    if (rowIdx > 0) sh.deleteRow(rowIdx);",
    "    return;",
    "  }",
    "  var nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  var rowVals = [sk, st, String(data.requester || '').trim(), String(data.substitute || '').trim(), String(data.reason || '').trim(), nowStr];",
    "  if (rowIdx > 0) sh.getRange(rowIdx, 1, 1, 6).setValues([rowVals]);",
    "  else sh.appendRow(rowVals);",
    "}",
    "",
    "// 비관리자 setOverride 호출의 권한 우회/덮어쓰기 차단",
    "function handleSetOverrideGuarded_(slotKey, data, isAdmin) {",
    "  if (isAdmin) {",
    "    setOverride_(slotKey, data);",
    "    return { status: 'success' };",
    "  }",
    "  var sk = String(slotKey || '').trim();",
    "  var st = String((data && data.status) || '').trim();",
    "  var stUp = st.toUpperCase();",
    "  var sub = String((data && data.substitute) || '').trim();",
    "  var req = String((data && data.requester) || '').trim();",
    "  // 안전 허용: 신규 개인 대타 요청(빈 슬롯에 substitute 없이 등록)만 제한 허용",
    "  if (sk && !sub && req && OPEN_SUB_STATUSES.indexOf(stUp) !== -1) {",
    "    return requestSubstitute_(sk, req, data.reason);",
    "  }",
    "  return { status: 'error', code: 'AUTH_REQUIRED', message: '관리자 인증이 필요합니다. 대타 지원/취소는 전용 버튼을 이용해 주세요.' };",
    "}",
    "",
    "function applySos_(slotKey, applicantName) {",
    "  var sk = String(slotKey || '').trim();",
    "  var applicant = String(applicantName || '').trim();",
    "  if (!sk || !applicant) return { status: 'error', code: 'INVALID_INPUT', message: '지원 정보를 확인해 주세요.' };",
    "  var sh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  if (rowIdx < 0) return { status: 'error', code: 'ALREADY_CLOSED', message: '마감되었습니다. 지원 감사합니다.' };",
    "  var cur = sh.getRange(rowIdx, 1, 1, 6).getValues()[0];",
    "  if (String(cur[1] || '').trim().toUpperCase() !== 'SOS_OPEN' || String(cur[3] || '').trim()) {",
    "    return { status: 'error', code: 'ALREADY_CLOSED', message: '마감되었습니다. 지원 감사합니다.' };",
    "  }",
    "  var nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  var acc = { status: 'ACCEPTED', requester: String(cur[2] || '공석'), substitute: applicant, reason: '긴급 구인 지원' };",
    "  sh.getRange(rowIdx, 1, 1, 6).setValues([[sk, acc.status, acc.requester, acc.substitute, acc.reason, nowStr]]);",
    "  return { status: 'success', message: '지원 감사합니다. 일정표를 확인해주세요.', record: acc };",
    "}",
    "",
    "// 개인 대타 요청 선착순 수락 (중복 덮어쓰기 방지)",
    "function applySubstitute_(slotKey, applicantName) {",
    "  var sk = String(slotKey || '').trim();",
    "  var applicant = String(applicantName || '').trim();",
    "  if (!sk || !applicant) return { status: 'error', code: 'INVALID_INPUT', message: '지원 정보를 확인해 주세요.' };",
    "  var sh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  if (rowIdx < 0) return { status: 'error', code: 'ALREADY_CLOSED', message: '마감되었습니다. 지원 감사합니다.' };",
    "  var cur = sh.getRange(rowIdx, 1, 1, 6).getValues()[0];",
    "  var curSt = String(cur[1] || '').trim().toUpperCase();",
    "  var curReq = String(cur[2] || '').trim();",
    "  var curSub = String(cur[3] || '').trim();",
    "  var curReason = String(cur[4] || '').trim();",
    "  if (OPEN_SUB_STATUSES.indexOf(curSt) === -1 || curSub) {",
    "    return { status: 'error', code: 'ALREADY_CLOSED', message: '마감되었습니다. 지원 감사합니다.' };",
    "  }",
    "  if (curReq && curReq === applicant) {",
    "    return { status: 'error', code: 'SELF_APPLY', message: '본인의 대타 요청에는 지원할 수 없습니다.' };",
    "  }",
    "  var nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  var acc = { status: 'ACCEPTED', requester: curReq, substitute: applicant, reason: curReason || '대타 지원' };",
    "  sh.getRange(rowIdx, 1, 1, 6).setValues([[sk, acc.status, acc.requester, acc.substitute, acc.reason, nowStr]]);",
    "  return { status: 'success', message: '지원 감사합니다. 일정표를 확인해주세요.', record: acc };",
    "}",
    "",
    "// 개인 대타 요청 등록 (기존 확정/구인 상태 덮어쓰기 차단)",
    "function requestSubstitute_(slotKey, requester, reason) {",
    "  var sk = String(slotKey || '').trim();",
    "  var req = String(requester || '').trim();",
    "  if (!sk || !req) return { status: 'error', code: 'INVALID_INPUT', message: '대타 요청 정보를 확인해 주세요.' };",
    "  var sh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  if (findRowByKey_(sh, sk) > 0) {",
    "    return { status: 'error', code: 'CONFLICT', message: '이미 요청 또는 변경된 일정입니다. 새로고침 후 확인해 주세요.' };",
    "  }",
    "  var nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  var cleanReason = String(reason || '대타 요청').trim();",
    "  sh.appendRow([sk, 'REQUESTED', req, '', cleanReason, nowStr]);",
    "  return { status: 'success', record: { status: 'REQUESTED', requester: req, substitute: '', reason: cleanReason } };",
    "}",
    "",
    "// 개인 대타 요청 취소 (관리자는 전체, 봉사자는 본인 대기 요청만 가능)",
    "function cancelSubstitute_(slotKey, requesterName, isAdmin) {",
    "  var sk = String(slotKey || '').trim();",
    "  if (!sk) return { status: 'error', code: 'INVALID_INPUT', message: '잘못된 슬롯 정보입니다.' };",
    "  var sh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  if (rowIdx < 0) return { status: 'success', message: '이미 취소된 요청입니다.' };",
    "  if (isAdmin) {",
    "    sh.deleteRow(rowIdx);",
    "    return { status: 'success' };",
    "  }",
    "  var cur = sh.getRange(rowIdx, 1, 1, 6).getValues()[0];",
    "  var curSt = String(cur[1] || '').trim().toUpperCase();",
    "  var curReq = String(cur[2] || '').trim();",
    "  var curSub = String(cur[3] || '').trim();",
    "  var caller = String(requesterName || '').trim();",
    "  if (OPEN_SUB_STATUSES.indexOf(curSt) !== -1 && !curSub && caller && curReq === caller) {",
    "    sh.deleteRow(rowIdx);",
    "    return { status: 'success' };",
    "  }",
    "  return { status: 'error', code: 'AUTH_REQUIRED', message: '본인의 대기 중인 대타 요청만 취소할 수 있습니다.' };",
    "}",
    "",
    "function saveAttendance_(body, isAdmin) {",
    "  var sk = String(body.slotKey || '').trim();",
    "  var nameStr = String(body.name || '').trim();",
    "  if (!sk || !nameStr || nameStr === '공석') {",
    "    return { status: 'error', code: 'INVALID_INPUT', message: '잘못된 슬롯 또는 봉사위원 정보입니다.' };",
    "  }",
    "  var dateStr = formatDateCell_(body.date || '');",
    "  var timeStr = normalizeTimeStr_(body.time || '');",
    "  var statusVal = String(body.status || 'X').trim().toUpperCase() === 'O' ? 'O' : 'X';",
    "  var todayKst = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');",
    "",
    "  if (!isAdmin) {",
    "    if (dateStr !== todayKst) return { status: 'error', code: 'DATE_FORBIDDEN', message: '당일 일정에만 출석을 확인할 수 있습니다.' };",
    "    if (statusVal !== 'O') return { status: 'error', code: 'CANCEL_FORBIDDEN', message: '출석 취소는 관리자만 가능합니다.' };",
    "    var ovSh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "    var ovRow = findRowByKey_(ovSh, sk);",
    "    if (ovRow > 0) {",
    "      var ovSt = String(ovSh.getRange(ovRow, 2).getValue() || '').trim().toUpperCase();",
    "      if (ovSt === 'SOS_OPEN') return { status: 'error', code: 'SLOT_CLOSED', message: '긴급 구인 중인 공석 슬롯은 출석 체크할 수 없습니다.' };",
    "    }",
    "  }",
    "",
    "  var sh = getOrCreateSheet_(SHEET_ATTENDANCE, ['슬롯키', '일자', '시간', '역할', '성함', '출석상태', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  if (!isAdmin && rowIdx > 0) {",
    "    var curAtt = sh.getRange(rowIdx, 1, 1, 6).getValues()[0];",
    "    var curName = String(curAtt[4] || '').trim();",
    "    var curSt = String(curAtt[5] || 'X').trim().toUpperCase();",
    "    if (curSt === 'O' && curName && curName !== nameStr) {",
    "      return { status: 'error', code: 'CONFLICT', message: '이미 다른 봉사위원의 출석이 기록되어 있습니다.' };",
    "    }",
    "  }",
    "",
    "  var nowDate = new Date();",
    "  var nowStr = Utilities.formatDate(nowDate, TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  var vals = [sk, dateStr, timeStr, String(body.roleIdx || '1'), nameStr, statusVal, nowStr];",
    "  if (rowIdx > 0) {",
    "    sh.getRange(rowIdx, 2, 1, 2).setNumberFormat('@');",
    "    sh.getRange(rowIdx, 1, 1, 7).setValues([vals]);",
    "  } else {",
    "    var targetRow = sh.getLastRow() + 1;",
    "    sh.getRange(targetRow, 2, 1, 2).setNumberFormat('@');",
    "    sh.getRange(targetRow, 1, 1, 7).setValues([vals]);",
    "  }",
    "  return { status: 'success', updatedAtMs: nowDate.getTime() };",
    "}",
    "",
    "function createMonthlySheet_(body) {",
    "  var year = parseInt(body.year, 10);",
    "  var month = parseInt(body.month, 10);",
    "  if (isNaN(year) || year < 2000 || year > 2100 || isNaN(month) || month < 1 || month > 12) {",
    "    return { status: 'error', code: 'INVALID_INPUT', message: '연/월 정보가 올바르지 않습니다.' };",
    "  }",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  var cap = Math.max(1, parseInt(body.slotCapacity, 10) || 2);",
    "  var ym = year + '-' + ('0' + month).slice(-2);",
    "  var sName = ym + ' 봉사배정표';",
    "  var gName = ym + ' 봉사달력';",
    "  var sSh = ss.getSheetByName(sName) || ss.insertSheet(sName);",
    "  sSh.clear();",
    "  var sHeaders = ['일자', '요일', '주차', '시간대'];",
    "  for (var r = 1; r <= cap; r++) sHeaders.push('봉사위원 ' + r);",
    "  sHeaders.push('비고');",
    "  sSh.getRange(1, 1, 1, sHeaders.length).setValues([sHeaders]).setFontWeight('bold').setBackground('#e2e8f0');",
    "  var sRows = Array.isArray(body.scheduleRows) ? body.scheduleRows : [];",
    "  if (sRows.length > 0) {",
    "    var normSRows = sRows.map(function (row) {",
    "      var line = [];",
    "      for (var c = 0; c < sHeaders.length; c++) line.push(row && row[c] !== undefined ? row[c] : '');",
    "      return line;",
    "    });",
    "    sSh.getRange(2, 1, normSRows.length, 1).setNumberFormat('@');",
    "    sSh.getRange(2, 1, normSRows.length, sHeaders.length).setValues(normSRows);",
    "  }",
    "  var gSh = ss.getSheetByName(gName) || ss.insertSheet(gName);",
    "  gSh.clear();",
    "  gSh.getRange(1, 1, 1, 7).setValues([['일', '월', '화', '수', '목', '금', '토']]).setFontWeight('bold').setHorizontalAlignment('center').setBackground('#fef3c7');",
    "  var gRows = Array.isArray(body.gridRows) ? body.gridRows : [];",
    "  if (gRows.length > 0) {",
    "    var normGRows = gRows.map(function (row) {",
    "      var line = [];",
    "      for (var c = 0; c < 7; c++) line.push(row && row[c] !== undefined ? row[c] : '');",
    "      return line;",
    "    });",
    "    gSh.getRange(2, 1, normGRows.length, 7).setValues(normGRows).setWrap(true).setVerticalAlignment('top');",
    "    gSh.setRowHeights(2, normGRows.length, 88);",
    "  }",
    "  return { status: 'success' };",
    "}",
    "",
    "// 틀고정 및 행 개수 제약 예외 방지를 위해 deleteRows 대신 clearContent 사용",
    "function resetNewSemester_(slotCapacity) {",
    "  ensureStandardSheets_(slotCapacity);",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  [SHEET_MEMBERS, SHEET_ROSTER, SHEET_OVERRIDES, SHEET_ATTENDANCE].forEach(function (name) {",
    "    var sh = ss.getSheetByName(name);",
    "    if (!sh) return;",
    "    var lastRow = sh.getLastRow();",
    "    var lastCol = Math.max(1, sh.getLastColumn());",
    "    if (lastRow >= 2) {",
    "      sh.getRange(2, 1, lastRow - 1, lastCol).clearContent();",
    "    }",
    "  });",
    "}"
  ].join('\n');
}

function copyBackendCodeToClipboard() {
  const codeText = buildGasBackendCode();
  const successMsg = '📋 Apps Script 백엔드 코드(v2.0 서버 인증)가 복사되었습니다. 시트 편집기에 붙여넣고 저장 후 새 배포(모든 사용자)로 반영해 주세요.';
  if (typeof copyTextToClipboard === 'function') {
    copyTextToClipboard(codeText, successMsg);
    return;
  }
  if (navigator.clipboard && window.isSecureContext && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(codeText)
      .then(() => showToast(successMsg))
      .catch(() => showToast('⚠️ 자동 복사에 실패했습니다. HTTPS 환경 또는 복사 권한을 확인해 주세요.'));
    return;
  }
  showToast('⚠️ 자동 복사를 지원하지 않는 환경입니다. 최신 브라우저에서 다시 시도해 주세요.');
}
