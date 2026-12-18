// =============================================================
// [구글 Apps Script 동기화 엔진 v2.0 - 2/3: 출석 큐, 데이터 동기화, 시트 UI 및 전환]
// 3-2단계 전체 수정본 (생략 없음 · final_critical_audit.md 3번 연동)
// 분할 출처: js/api-gas.js (수정 B안 1-2단계)
// 로드 순서: js/state-utils.js, js/pwa-env.js, js/api-gas-core.js 이후 /
//            js/api-gas.js(Code.gs 생성기) 및 뷰 모듈보다 먼저 로드
// 의존성: js/api-gas-core.js(getAdminToken, clearAdminToken, hasValidAdminToken,
//                           clearLegacyStoredPassword, handleAdminAuthExpired,
//                           postGasJson, postGasAction, adminLogoutViaGas),
//         js/state-utils.js(safeStorage, showToast, openModal, closeModal,
//                           normalizeTimeStr, getKoreaTodayStr),
//         js/pwa-env.js(isValidGasUrl, normalizeGasUrlKey, getAppBaseUrl,
//                       clearPendingSyncQueues, resetSchoolContextForSwitch,
//                       updateDynamicPwaManifest, encodeLibParam,
//                       clearSchoolUrlQuery, syncBrowserUrlWithGas),
//         js/sos-engine.js(syncPendingOverridesWithServer, renderSosFloatingBanner - 런타임 호출),
//         js/views-admin.js(isTimeSlotsProtectedFromSync, clearTimeSlotsDirty,
//                           isBasicSettingsProtectedFromSync, clearBasicSettingsDirty - 런타임 호출),
//         js/app.js(showTab, renderAllViews - 런타임 호출)
//
// [반영 사항 요약]
// 1. 기본 설정 보호 연동 (current_critical_audit.md 1번):
//    applyServerSystemData()에서 isBasicSettingsProtectedFromSync()를 호출해
//    편집 중·10분 저장 대기 창 동안 7개 운영 설정 전역 상태와 캐시 덮어쓰기를 차단
// 2. 세션/캐시/플래그 일괄 정리 (current_critical_audit.md 2번):
//    연동 해제, 최초 시트 연결, 해제 후 재연결, 타 학교 전환 시 관리자 상태,
//    헤더 버튼, admin 탭, timeSlots/basicSettings dirty, 이전 학교 캐시를 완전 정리
// 3. 모달 종료 비동기 history.back() 충돌 차단 (final_critical_audit.md 1번):
//    executeDisconnectConfirmed()에서 closeModal('disconnectModal', false)를 사용하고
//    고아 modal 히스토리 항목을 현재 탭 상태로 replaceState 치환
// 4. iOS 홈 화면 추가 및 주소창 ?lib=... 연동 (final_critical_audit.md 3번 · 3-2단계):
//    - executeDisconnectConfirmed(): clearSchoolUrlQuery({ force: true })로 쿼리를 제거해
//      연동 해제 후 새로고침 시 이전 시트로 자동 재연결되는 현상 차단
//    - saveGasUrlFromSettings(): syncBrowserUrlWithGas(gasApiUrl, { force: true, clearWhenInvalid: true })로
//      최초 연결·재연결·타 학교 전환 시 주소창 ?lib=...를 즉시 갱신(로그인 모달 pushState 이전에 반영)
//    - updateDedicatedShareUI(): pwa-env.js의 encodeLibParam()을 재사용해 인코딩 기준 일원화
// =============================================================

// 출석 대기 큐(lib_pending_attendance) 정책 상수
const PENDING_ATT_TTL_MS = 30 * 60 * 1000;      // 최대 보존 시간(30분)
const PENDING_ATT_RETRY_COOLDOWN_MS = 15000;    // 항목별 재전송 최소 간격(15초)
const PENDING_ATT_MAX_RETRIES = 5;              // 항목당 최대 재전송 횟수

let _isSettingUpSheets = false;

// -------------------------------------------------------------
// 0. 동기화 모듈 내부 공통 헬퍼
// -------------------------------------------------------------

// 현재 전역에 설정된 Apps Script 웹 앱 URL 반환
function _getSyncActiveGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

// 비교용 GAS URL 정규화 (쿼리/해시/끝 슬래시 제거)
function _normalizeSyncGasUrlKey(url) {
  const withoutQuery = String(url || '').split('#')[0].split('?')[0].trim();
  if (typeof normalizeGasUrlKey === 'function') {
    return normalizeGasUrlKey(withoutQuery);
  }
  return withoutQuery.replace(/\/+$/, '');
}

// 두 URL이 동일한 학교 시트 웹 앱을 가리키는지 비교
function _isSameSyncGasUrl(urlA, urlB) {
  if (typeof _isSameGasUrl === 'function') {
    return _isSameGasUrl(urlA, urlB);
  }
  const keyA = _normalizeSyncGasUrlKey(urlA);
  const keyB = _normalizeSyncGasUrlKey(urlB);
  return !!(keyA && keyB && keyA === keyB);
}

// 현재 탭 history.state 보존 헬퍼 (폴백 전용)
function _getSyncPreservedHistoryState() {
  try {
    if (window.history.state && window.history.state.appPage) {
      return window.history.state;
    }
  } catch (e) {}
  return {
    appPage: 'main',
    tab: (typeof currentActiveTab !== 'undefined' && currentActiveTab) ? currentActiveTab : 'today'
  };
}

// 주소창에서 ?lib= / ?gas= 쿼리를 안전하게 제거 (pwa-env.js 헬퍼 우선 호출 + 동일 규칙 폴백)
function _clearSchoolUrlQuerySafe(options = {}) {
  if (typeof clearSchoolUrlQuery === 'function') {
    clearSchoolUrlQuery(options);
    return;
  }
  try {
    if (!window.location.origin || window.location.origin === 'null') return;
    if (!window.location.search) return;

    const baseUrl = (typeof getAppBaseUrl === 'function' && getAppBaseUrl())
      ? getAppBaseUrl()
      : (window.location.origin + window.location.pathname);
    const existingParams = new URLSearchParams(window.location.search);
    if (!existingParams.has('lib') && !existingParams.has('gas')) return;

    const remainingParts = [];
    existingParams.forEach((value, key) => {
      if (key !== 'lib' && key !== 'gas') {
        remainingParts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
      }
    });

    const hashPart = window.location.hash || '';
    const nextUrl = remainingParts.length > 0
      ? `${baseUrl}?${remainingParts.join('&')}${hashPart}`
      : `${baseUrl}${hashPart}`;
    if (nextUrl !== window.location.href) {
      window.history.replaceState(_getSyncPreservedHistoryState(), document.title, nextUrl);
    }
  } catch (e) {}
}

// 주소창에 현재 학교의 정규 ?lib=... 쿼리를 안전하게 반영 (pwa-env.js 헬퍼 우선 호출 + 동일 규칙 폴백)
function _syncBrowserUrlWithGasSafe(gasUrl, options = {}) {
  if (typeof syncBrowserUrlWithGas === 'function') {
    syncBrowserUrlWithGas(gasUrl, options);
    return;
  }
  try {
    const cleanGas = String(gasUrl || '').trim();
    const isValid = (typeof isValidGasUrl === 'function')
      ? isValidGasUrl(cleanGas)
      : /^https:\/\/script\.google\.com\//i.test(cleanGas);
    if (!isValid) {
      if (options.clearWhenInvalid) _clearSchoolUrlQuerySafe(options);
      return;
    }
    if (!window.location.origin || window.location.origin === 'null') return;

    const encodedLib = (typeof encodeLibParam === 'function')
      ? encodeLibParam(cleanGas)
      : encodeURIComponent(btoa(cleanGas));
    if (!encodedLib) return;

    const baseUrl = (typeof getAppBaseUrl === 'function' && getAppBaseUrl())
      ? getAppBaseUrl()
      : (window.location.origin + window.location.pathname);
    const existingParams = new URLSearchParams(window.location.search || '');
    const nextParts = [];
    existingParams.forEach((value, key) => {
      if (key !== 'lib' && key !== 'gas') {
        nextParts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
      }
    });
    nextParts.push(`lib=${encodedLib}`);

    const hashPart = window.location.hash || '';
    const nextUrl = `${baseUrl}?${nextParts.join('&')}${hashPart}`;
    if (nextUrl !== window.location.href) {
      window.history.replaceState(_getSyncPreservedHistoryState(), document.title, nextUrl);
    }
  } catch (e) {}
}

// 시간대(B12) 및 기본 설정(B2, B6:B11) 편집·대기 보호 플래그 일괄 해제
function _clearAllSettingsDirtyFlags() {
  if (typeof clearTimeSlotsDirty === 'function') {
    clearTimeSlotsDirty();
  } else {
    window._timeSlotsDirty = false;
    window._timeSlotsDirtyAt = 0;
    window._timeSlotsDirtySig = '';
    try { safeStorage.removeItem('lib_time_slots_dirty'); } catch (e) {}
  }

  if (typeof clearBasicSettingsDirty === 'function') {
    clearBasicSettingsDirty();
  } else {
    window._basicSettingsEditingDirty = false;
    window._basicSettingsPendingDirty = false;
    window._basicSettingsPendingDirtyAt = 0;
    window._basicSettingsPendingDirtySig = '';
    try { safeStorage.removeItem('lib_basic_settings_dirty'); } catch (e) {}
  }
}

// 관리자 UI/세션 메모리 상태 초기화 (토큰 폐기·연동 해제·재연동 시 공통 호출)
function _resetAdminSessionUIState(leaveAdminTab = true) {
  if (typeof isAdminLoggedIn !== 'undefined') isAdminLoggedIn = false;
  if (typeof activeEditingSlotId !== 'undefined') activeEditingSlotId = null;

  const headerBtnText = document.getElementById('adminHeaderBtnText');
  if (headerBtnText) headerBtnText.textContent = '관리자';

  const admPwIn = document.getElementById('cfgAdminPwInput');
  if (admPwIn) admPwIn.value = '';

  if (
    leaveAdminTab &&
    typeof currentActiveTab !== 'undefined' &&
    currentActiveTab === 'admin' &&
    typeof showTab === 'function'
  ) {
    showTab('today', false);
  }
}

// 연동 해제 시 이전 학교의 명부·순번·대타·출석 캐시 정리 (원본 구글 시트는 보존)
function _clearLocalSchoolDataCaches() {
  if (typeof membersData !== 'undefined') membersData = [];
  if (typeof rosterData !== 'undefined') rosterData = [];
  if (typeof overrideLog !== 'undefined') overrideLog = {};
  if (typeof attendanceLog !== 'undefined') attendanceLog = {};
  if (typeof serverTodayKst !== 'undefined') serverTodayKst = '';

  try {
    safeStorage.removeItem('lib_cache_members');
    safeStorage.removeItem('lib_cache_roster');
    safeStorage.removeItem('lib_cache_overrides');
    safeStorage.removeItem('lib_cache_attendance');
  } catch (e) {}
}

// 출석 대기 큐 안전 읽기
function _readPendingAttendanceStore() {
  try {
    const parsed = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch (e) {}
  return {};
}

// 출석 대기 큐 안전 저장
function _writePendingAttendanceStore(mapObj) {
  try {
    safeStorage.setItem('lib_pending_attendance', JSON.stringify(mapObj || {}));
  } catch (e) {
    console.error('_writePendingAttendanceStore error:', e);
  }
}

// -------------------------------------------------------------
// 4. 출석 대기 큐(lib_pending_attendance) 안전 병합 및 재전송 엔진
// -------------------------------------------------------------
function reconcilePendingAttendanceWithServer(serverAttendance, reqGasUrl, reqSeq) {
  const mergedAttendance = Object.assign({}, serverAttendance || {});
  const pendingMap = _readPendingAttendanceStore();

  window._pendingAttendanceInFlight = window._pendingAttendanceInFlight || {};
  const effectiveTodayKst = (typeof getKoreaTodayStr === 'function') ? getKoreaTodayStr() : '';
  const hasAdmin = (typeof hasValidAdminToken === 'function') && hasValidAdminToken();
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
    if ((now - Number(pRec.ts) > PENDING_ATT_TTL_MS) || retries >= PENDING_ATT_MAX_RETRIES) {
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
    // 동일 시간대 타 슬롯의 이름 기반 fallback 레코드가 현재 슬롯과 혼동되지 않도록 검증
    const validNameServerRec = (nameServerRec && (!nameServerRec.slotKey || nameServerRec.slotKey === slotKey))
      ? nameServerRec
      : null;
    const serverRec = slotServerRec || validNameServerRec;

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
    if (
      slotServerRec &&
      (!slotServerRec.name || slotServerRec.name === pRec.name) &&
      Number(slotServerRec.updatedAtMs || 0) >= Number(pRec.ts || 0)
    ) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    // 재전송 대상 조건: 출석 'O' (또는 유효한 관리자 토큰 보유 시 관리자 'X' 취소)
    const shouldKeepLocal = (pRec.status === 'O') || (isAdminEntry && hasAdmin && pRec.status === 'X');
    if (!shouldKeepLocal) {
      delete pendingMap[pKey];
      pendingDirty = true;
      return;
    }

    mergedAttendance[pKey] = Object.assign({}, pRec);
    if (pRec.name && pRec.name !== '공석') {
      mergedAttendance[`${pRec.date}_${pRec.time}_${pRec.name}`] = Object.assign({}, pRec);
    }

    // 관리자 전용 기록은 유효한 adminToken이 있을 때만 재전송 (권한 없는 오발송 방지)
    if (isAdminEntry && !hasAdmin) return;

    // 재전송 쿨다운 및 동일 키 중복 요청 방지
    if (window._pendingAttendanceInFlight[pKey]) return;
    if (now - Number(pRec.lastRetryAt || 0) < PENDING_ATT_RETRY_COOLDOWN_MS) return;

    if (typeof postGasJson !== 'function') return;

    pRec.lastRetryAt = now;
    pRec.retryCount = retries + 1;
    pendingMap[pKey] = pRec;
    pendingDirty = true;
    window._pendingAttendanceInFlight[pKey] = true;

    const sentTs = Number(pRec.ts);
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
      // 요청 도중 학교 전환/연동 해제가 발생했으면 이전 큐·캐시를 건드리지 않음
      if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl)) return;

      const latestPending = _readPendingAttendanceStore();
      // 대기 중 같은 키가 더 최신 타임스탬프로 덮어써졌으면 건드리지 않음
      if (!latestPending[pKey] || Number(latestPending[pKey].ts || 0) !== sentTs) return;

      if (res && res.ok) {
        const serverUpdatedAtMs = Number((res.data && res.data.updatedAtMs) || sentTs);
        if (
          typeof attendanceLog === 'object' &&
          attendanceLog !== null &&
          attendanceLog[pKey] &&
          Number(attendanceLog[pKey].ts || 0) === sentTs
        ) {
          attendanceLog[pKey] = Object.assign({}, attendanceLog[pKey], { updatedAtMs: serverUpdatedAtMs });
          const fbKey = `${pRec.date}_${pRec.time}_${pRec.name}`;
          if (
            attendanceLog[fbKey] &&
            (!attendanceLog[fbKey].slotKey || attendanceLog[fbKey].slotKey === slotKey) &&
            Number(attendanceLog[fbKey].ts || 0) === sentTs
          ) {
            attendanceLog[fbKey] = Object.assign({}, attendanceLog[fbKey], { updatedAtMs: serverUpdatedAtMs });
          }
          try { safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog)); } catch (e) {}
        }
        delete latestPending[pKey];
        _writePendingAttendanceStore(latestPending);
        return;
      }

      const errCode = res && res.data && res.data.code;
      // 영구 거부(날짜 제한, 권한 없음, 충돌, 공석/마감, 잘못된 입력) 시 무한 루프 차단 및 큐 즉시 폐기
      if (res && !res.networkError && errCode !== 'LOCK_BUSY') {
        delete latestPending[pKey];
        _writePendingAttendanceStore(latestPending);
        if (typeof fetchGasData === 'function') fetchGasData(true);
      }
    }).catch(() => {
      delete window._pendingAttendanceInFlight[pKey];
    });
  });

  if (pendingDirty && _isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl) && reqSeq === window._gasFetchSeq) {
    _writePendingAttendanceStore(pendingMap);
  }

  return mergedAttendance;
}

// -------------------------------------------------------------
// 5. 구글 시트 전체 데이터 동기화 (인증 시 POST getAdminData, 비인증 시 GET)
// -------------------------------------------------------------
function applyServerSystemData(data, reqGasUrl, reqSeq, silent) {
  if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl) || reqSeq !== window._gasFetchSeq) return;
  if (!data || typeof data !== 'object') return;

  try {
    const statusBadge = document.getElementById('sheetConnectionStatusBadge');
    if (typeof clearLegacyStoredPassword === 'function') {
      clearLegacyStoredPassword();
    }

    // 인증된 응답에 포함된 시트 메타데이터 갱신 (비인증 응답에서는 빈 값으로 전달됨)
    if (data.spreadsheetUrl) {
      const rawSheetUrl = String(data.spreadsheetUrl).trim();
      if (/^https:\/\//i.test(rawSheetUrl)) {
        connectedSheetUrl = rawSheetUrl;
        safeStorage.setItem('lib_connected_sheet_url', connectedSheetUrl);
      }
    }
    if (data.spreadsheetId) {
      const rawSheetId = String(data.spreadsheetId).trim();
      if (/^[a-zA-Z0-9-_]+$/.test(rawSheetId)) {
        connectedSheetId = rawSheetId;
        safeStorage.setItem('lib_connected_sheet_id', connectedSheetId);
      }
    }
    updateConnectedSheetUI();

    // 관리자 이름/아이디 (포커스 보호)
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

    // 기본 설정 7개 항목 보호 판별 (편집 중·10분 저장 대기 창 동안 전역/캐시 덮어쓰기 차단)
    const serverBasicCfg = {
      libraryName: (data.libraryName !== undefined) ? String(data.libraryName).trim() : orgName,
      cycleType: (data.cycleType !== undefined) ? String(data.cycleType).trim() : cycleType,
      slotCapacity: (data.slotCapacity !== undefined)
        ? Math.min(20, Math.max(1, parseInt(data.slotCapacity, 10) || 2))
        : slotCapacity,
      operatingDays: Array.isArray(data.operatingDays)
        ? data.operatingDays.map(d => String(d || '').trim()).filter(Boolean)
        : operatingDays,
      autoHolidaysClose: (data.autoHolidaysClose !== undefined)
        ? (data.autoHolidaysClose === true || data.autoHolidaysClose === 'true')
        : autoHolidaysClose,
      cycleBaseDate: (data.cycleBaseDate !== undefined) ? String(data.cycleBaseDate).trim() : cycleBaseDate,
      cycleBaseWeek: (data.cycleBaseWeek !== undefined)
        ? Math.min(4, Math.max(1, parseInt(data.cycleBaseWeek, 10) || 1))
        : cycleBaseWeek
    };

    const isBasicProtected = (typeof isBasicSettingsProtectedFromSync === 'function')
      ? isBasicSettingsProtectedFromSync(serverBasicCfg)
      : !!window._basicSettingsEditingDirty;

    if (!isBasicProtected) {
      if (data.libraryName !== undefined && String(data.libraryName).trim() !== '') {
        orgName = String(data.libraryName).trim();
        safeStorage.setItem('lib_org_name', orgName);
      }
      if (data.cycleType !== undefined) {
        const nextCycle = String(data.cycleType).trim();
        if (['1주', '2주', '1달'].includes(nextCycle)) {
          cycleType = nextCycle;
          safeStorage.setItem('lib_cycle_type', cycleType);
        }
      }
      if (data.slotCapacity !== undefined && data.slotCapacity !== '') {
        slotCapacity = Math.min(20, Math.max(1, parseInt(data.slotCapacity, 10) || slotCapacity));
        safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
      }
      if (Array.isArray(data.operatingDays) && data.operatingDays.length > 0) {
        const cleanedDays = data.operatingDays.map(d => String(d || '').trim()).filter(Boolean);
        if (cleanedDays.length > 0) {
          operatingDays = cleanedDays;
          safeStorage.setItem('lib_operating_days', JSON.stringify(operatingDays));
        }
      }
      if (data.autoHolidaysClose !== undefined) {
        autoHolidaysClose = (data.autoHolidaysClose === true || data.autoHolidaysClose === 'true');
        safeStorage.setItem('lib_auto_holidays', String(autoHolidaysClose));
      }
      if (data.cycleBaseDate !== undefined) {
        const nextBaseDate = String(data.cycleBaseDate).trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(nextBaseDate)) {
          cycleBaseDate = nextBaseDate;
          safeStorage.setItem('lib_cycle_base_date', cycleBaseDate);
        }
      }
      if (data.cycleBaseWeek !== undefined && data.cycleBaseWeek !== '') {
        cycleBaseWeek = Math.min(4, Math.max(1, parseInt(data.cycleBaseWeek, 10) || 1));
        safeStorage.setItem('lib_cycle_base_week', String(cycleBaseWeek));
      }
    }

    // 운영 시간대(B12) 보호 판별 (인라인 편집 중·10분 저장 대기 창 동안 덮어쓰기 차단)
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
      const hasAdmin = (typeof hasValidAdminToken === 'function') && hasValidAdminToken();
      const isAdminAuthenticatedResponse = !!data.isAdminSession;
      const isNewServerPublicResponse = (data.authMode === 'server-token' && !isAdminAuthenticatedResponse);
      if (!isNewServerPublicResponse) {
        membersData = data.members;
        safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
      } else if (!hasAdmin) {
        // 비인증 상태에서는 이전 개인정보 명부 캐시를 메모리에 남기지 않음
        membersData = [];
        safeStorage.removeItem('lib_cache_members');
      }
    }

    if (Array.isArray(data.roster)) {
      rosterData = data.roster.map(r => Object.assign({}, r, { time: normalizeTimeStr(r.time) }));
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
      const rawToday = String(data.serverTodayKst).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawToday)) {
        serverTodayKst = rawToday;
      }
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
  } catch (err) {
    console.error('applyServerSystemData error:', err);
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
      if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl) || reqSeq !== window._gasFetchSeq) return;
      if (statusBadge && !silent) {
        statusBadge.textContent = '연결 대기';
        statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500';
      }
    });
}

function fetchGasData(silent = false) {
  const reqGasUrl = _getSyncActiveGasUrl();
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
  const adminToken = (typeof getAdminToken === 'function') ? getAdminToken() : '';
  if (adminToken && typeof postGasJson === 'function') {
    return postGasJson(
      { action: 'getAdminData', adminToken },
      { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }
    ).then(res => {
      if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl) || reqSeq !== window._gasFetchSeq) return;

      if (res && res.ok && res.data) {
        applyServerSystemData(Object.assign({}, res.data, { isAdminSession: true }), reqGasUrl, reqSeq, silent);
        return;
      }

      if (res && res.data && res.data.code === 'AUTH_REQUIRED') {
        if (typeof handleAdminAuthExpired === 'function') {
          handleAdminAuthExpired(res.data.message);
        }
        return fetchPublicGasData(reqGasUrl, reqSeq, silent);
      }

      // 구버전 Code.gs(v1.19 이하)에서 getAdminData 액션이 없을 경우 공개 GET으로 안전 폴백
      if (res && res.data && String(res.data.message || '').indexOf('Unknown POST action') !== -1) {
        return fetchPublicGasData(reqGasUrl, reqSeq, silent);
      }

      if (statusBadge && !silent) {
        statusBadge.textContent = '연결 대기';
        statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500';
      }
    }).catch(() => {
      if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl) || reqSeq !== window._gasFetchSeq) return;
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
  const statusBadge = document.getElementById('sheetConnectionStatusBadge');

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

  if (statusBadge && !_getSyncActiveGasUrl()) {
    statusBadge.textContent = '미연동';
    statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500 whitespace-nowrap';
  }

  updateDedicatedShareUI();
}

function updateDedicatedShareUI() {
  const shareCard = document.getElementById('dedicatedSchoolShareCard');
  const urlInput = document.getElementById('dedicatedShareUrlInput');
  const trimmedUrl = _getSyncActiveGasUrl();
  if (!shareCard || !urlInput) return;

  if (!trimmedUrl || (typeof isValidGasUrl === 'function' && !isValidGasUrl(trimmedUrl))) {
    urlInput.value = '';
    shareCard.classList.add('hidden');
    return;
  }

  const cleanOrigin = (typeof getAppBaseUrl === 'function' && getAppBaseUrl())
    ? getAppBaseUrl()
    : ((window.location.origin && window.location.origin !== 'null') ? (window.location.origin + window.location.pathname) : '');
  if (!cleanOrigin) {
    urlInput.value = '';
    shareCard.classList.add('hidden');
    return;
  }

  try {
    // pwa-env.js의 encodeLibParam()을 재사용해 주소창 쿼리·매니페스트·공유 링크 인코딩 통일
    const encodedLib = (typeof encodeLibParam === 'function')
      ? encodeLibParam(trimmedUrl)
      : encodeURIComponent(btoa(trimmedUrl));
    if (!encodedLib) {
      urlInput.value = '';
      shareCard.classList.add('hidden');
      return;
    }

    const fullShareUrl = `${cleanOrigin}?lib=${encodedLib}`;
    urlInput.value = fullShareUrl;
    shareCard.classList.remove('hidden');
    if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
  } catch (e) {
    urlInput.value = '';
    shareCard.classList.add('hidden');
  }
}

function downloadCurrentSheetAsExcel() {
  const sId = connectedSheetId || extractSpreadsheetId(connectedSheetUrl);
  if (!sId || !/^[a-zA-Z0-9-_]+$/.test(sId)) {
    showToast('⚠️ 연결된 구글 시트가 없습니다. 먼저 관리자 로그인 및 [1. 구글 시트 연동]을 진행해 주세요.');
    return;
  }
  try {
    const exportUrl = `https://docs.google.com/spreadsheets/d/${sId}/export?format=xlsx`;
    const safeOrgFile = String(orgName || '꿈빛도서관').replace(/[\\/:*?"<>|]/g, '_').trim() || '꿈빛도서관';
    const a = document.createElement('a');
    a.href = exportUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.download = `${safeOrgFile}_봉사단_시트백업.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast(`📥 [${orgName || '꿈빛도서관'}] 전체 스프레드시트 엑셀 백업 다운로드가 시작되었습니다.`);
  } catch (err) {
    console.error('downloadCurrentSheetAsExcel error:', err);
    showToast('⚠️ 시트 엑셀 백업 다운로드 중 오류가 발생했습니다.');
  }
}

// 연동 해제 확인 모달 열기 (index.html [스프레드시트 연동 해제] 버튼 연결)
function disconnectCurrentGoogleSheet() {
  if (typeof isAdminLoggedIn !== 'undefined' && !isAdminLoggedIn) {
    if (typeof openModal === 'function') openModal('adminLoginModal');
    return;
  }
  const activeUrl = _getSyncActiveGasUrl();
  if (!activeUrl && !connectedSheetUrl && !connectedSheetId) {
    showToast('현재 연동된 구글 스프레드시트가 없습니다.');
    return;
  }
  if (typeof openModal === 'function') {
    openModal('disconnectModal');
  }
}

// 연동 해제 실행: 세션/캐시/dirty 정리, 비동기 history.back() 차단 및 주소창 ?lib=... 제거
function executeDisconnectConfirmed() {
  try {
    // closeModal('disconnectModal', false)로 비동기 popstate를 차단하고, 직후 고아 modal 항목을 치환하기 위해 확인
    let hadDisconnectModalHistory = false;
    try {
      hadDisconnectModalHistory = !!(
        history.state &&
        history.state.appPage === 'modal' &&
        history.state.modalId === 'disconnectModal'
      );
    } catch (e) {
      hadDisconnectModalHistory = false;
    }

    if (typeof closeModal === 'function') closeModal('disconnectModal', false);

    const prevUrl = _getSyncActiveGasUrl();
    const prevToken = (typeof getAdminToken === 'function') ? getAdminToken() : '';

    // state-utils.js showToast 필터에 걸리지 않도록 isAdminLoggedIn 해제 전에 안내 토스트 출력
    showToast('🔌 구글 스프레드시트 연동이 해제되었습니다. 원본 시트는 드라이브에 안전하게 보존되었습니다.');

    if (prevUrl && prevToken && typeof adminLogoutViaGas === 'function') {
      adminLogoutViaGas(prevUrl, prevToken);
    }
    if (typeof clearAdminToken === 'function') clearAdminToken();
    if (typeof clearLegacyStoredPassword === 'function') clearLegacyStoredPassword();

    // 진행 중인 이전 시트 GET/POST 응답 무효화
    window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;
    window._pendingAttendanceInFlight = {};

    // lib_last_gas_url은 유지하여 추후 다른 학교 ?lib=... 링크 진입 시 학교 전환 감지가 작동하도록 보장
    gasApiUrl = '';
    connectedSheetUrl = '';
    connectedSheetId = '';
    safeStorage.removeItem('lib_gas_url');
    safeStorage.removeItem('lib_connected_sheet_url');
    safeStorage.removeItem('lib_connected_sheet_id');

    const gasIn = document.getElementById('cfgGasUrlInput');
    if (gasIn) gasIn.value = '';

    _clearAllSettingsDirtyFlags();

    if (typeof clearPendingSyncQueues === 'function') {
      clearPendingSyncQueues();
    } else {
      safeStorage.removeItem('lib_pending_overrides');
      safeStorage.removeItem('lib_pending_attendance');
      window._latestServerOverrides = null;
      window._sosMemoryGuard = {};
      window._sosCacheMemory = {};
      window._knownSubstitutes = {};
      window._sosBootSyncedOnce = false;
      if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
    }

    _clearLocalSchoolDataCaches();
    _resetAdminSessionUIState(true);

    // 닫힌 disconnectModal이 남긴 고아 modal 항목(또는 이탈한 admin 탭 상태)을 현재 탭 상태로 먼저 치환
    const nextTab = (typeof currentActiveTab !== 'undefined' && currentActiveTab) ? currentActiveTab : 'today';
    let shouldReplaceMainTabState = hadDisconnectModalHistory;
    if (!shouldReplaceMainTabState) {
      try {
        shouldReplaceMainTabState = !!(
          history.state &&
          history.state.appPage === 'main' &&
          history.state.tab === 'admin' &&
          nextTab === 'today'
        );
      } catch (e) {}
    }
    if (shouldReplaceMainTabState) {
      try {
        history.replaceState({ appPage: 'main', tab: nextTab }, document.title);
      } catch (e) {}
    }

    // 3-2단계: 주소창의 ?lib= / ?gas= 제거 (새로고침 시 이전 시트로 자동 재연결되는 현상 원천 차단)
    _clearSchoolUrlQuerySafe({ force: true });

    updateConnectedSheetUI();
    if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
    if (typeof renderAllViews === 'function') renderAllViews();
  } catch (err) {
    console.error('executeDisconnectConfirmed error:', err);
    showToast('⚠️ 시트 연동 해제 처리 중 오류가 발생했습니다.');
  }
}

// Apps Script 웹 앱 URL 저장 및 최초 연결·재연결·타 학교 전환 처리 (index.html [연동 저장] 버튼 연결)
function saveGasUrlFromSettings() {
  try {
    if (typeof isAdminLoggedIn !== 'undefined' && !isAdminLoggedIn) {
      if (typeof openModal === 'function') openModal('adminLoginModal');
      return;
    }

    const inEl = document.getElementById('cfgGasUrlInput');
    const val = inEl ? inEl.value.trim() : '';
    if (!val) {
      showToast('Apps Script 웹 앱 URL을 입력해 주세요.');
      return;
    }
    const isValidUrl = (typeof isValidGasUrl === 'function')
      ? isValidGasUrl(val)
      : /^https:\/\/script\.google\.com\//i.test(val);
    if (!isValidUrl) {
      showToast('⚠️ 올바른 Google Apps Script 웹 앱 URL(https://script.google.com/...)을 입력해 주세요.');
      return;
    }

    const prevActiveUrl = String(_getSyncActiveGasUrl() || safeStorage.getItem('lib_gas_url') || '').trim();
    const prevLastUrl = String(safeStorage.getItem('lib_last_gas_url') || '').trim();
    const prevComparable = _normalizeSyncGasUrlKey(prevActiveUrl || prevLastUrl);
    const nextNormalized = _normalizeSyncGasUrlKey(val);
    const isDifferentSchool = !!(prevComparable && prevComparable !== nextNormalized);
    const wasDisconnected = !_normalizeSyncGasUrlKey(prevActiveUrl);
    const hadAdminSession = (typeof isAdminLoggedIn !== 'undefined' && !!isAdminLoggedIn) ||
      ((typeof hasValidAdminToken === 'function') && hasValidAdminToken());

    // 진행 중인 이전 시트 응답 무효화
    window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;
    window._pendingAttendanceInFlight = {};

    if (isDifferentSchool || wasDisconnected) {
      const prevToken = (typeof getAdminToken === 'function') ? getAdminToken() : '';
      if (prevActiveUrl && prevToken && typeof adminLogoutViaGas === 'function') {
        adminLogoutViaGas(prevActiveUrl, prevToken);
      }
      if (typeof clearAdminToken === 'function') clearAdminToken();
      if (typeof clearLegacyStoredPassword === 'function') clearLegacyStoredPassword();

      _clearAllSettingsDirtyFlags();

      if (isDifferentSchool) {
        if (typeof resetSchoolContextForSwitch === 'function') resetSchoolContextForSwitch();
        else if (typeof clearPendingSyncQueues === 'function') clearPendingSyncQueues();
      } else if (typeof clearPendingSyncQueues === 'function') {
        clearPendingSyncQueues();
      }

      // 로컬 관리자 세션 또는 이전 학교 토큰 세션을 안전하게 종료하고 today 탭으로 복귀
      _resetAdminSessionUIState(true);
    } else if (hadAdminSession && (typeof hasValidAdminToken !== 'function' || !hasValidAdminToken())) {
      // 같은 URL이라도 토큰이 없으면 불일치 관리자 상태를 정리
      _resetAdminSessionUIState(true);
    }

    // admin 탭 이탈 시 history.state.tab도 today로 정규화
    if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'today') {
      try {
        if (history.state && history.state.appPage === 'main' && history.state.tab === 'admin') {
          history.replaceState({ appPage: 'main', tab: 'today' }, document.title);
        }
      } catch (e) {}
    }

    gasApiUrl = val;
    safeStorage.setItem('lib_gas_url', gasApiUrl);
    safeStorage.setItem('lib_last_gas_url', gasApiUrl);
    if (inEl) inEl.value = gasApiUrl;

    // 3-2단계: 재로그인 모달 pushState 이전에 주소창 ?lib=...를 새 학교 키로 갱신
    // (새로고침 시 이전 학교로 복귀하거나 iOS 홈 화면 추가 시 연동 키가 누락되는 현상 차단)
    _syncBrowserUrlWithGasSafe(gasApiUrl, { force: true, clearWhenInvalid: true });

    if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();

    if (isDifferentSchool) {
      if (typeof renderAllViews === 'function') renderAllViews();
      // showToast()의 비관리자 키워드 필터를 피하기 위해 명확한 안내 문구 사용
      showToast('🔄 다른 학교 시트로 전환되어 이전 캐시·대기 큐·세션을 초기화했습니다. 관리자 계정으로 다시 로그인해 주세요.');
      if (hadAdminSession && typeof openModal === 'function') {
        openModal('adminLoginModal');
      }
    } else if (wasDisconnected) {
      if (typeof renderAllViews === 'function') renderAllViews();
      showToast('🔗 시트 주소가 저장되었습니다. 보안을 위해 시트 관리자 계정으로 다시 로그인해 주세요.');
      if (hadAdminSession && typeof openModal === 'function') {
        openModal('adminLoginModal');
      }
    } else if (hadAdminSession && (typeof hasValidAdminToken !== 'function' || !hasValidAdminToken())) {
      showToast('🔐 보안을 위해 시트 관리자 계정으로 다시 로그인해 주세요.');
      if (typeof openModal === 'function') openModal('adminLoginModal');
    }

    fetchGasData(false);
  } catch (err) {
    console.error('saveGasUrlFromSettings error:', err);
    showToast('⚠️ 시트 주소 저장 중 오류가 발생했습니다.');
  }
}

// -------------------------------------------------------------
// 7. 엑셀/명부/순번/탭구성 동기화 (실제 JSON 성공 여부 검증)
// -------------------------------------------------------------
function syncExcelBatchToGas(members, roster) {
  const reqGasUrl = _getSyncActiveGasUrl();
  if (!reqGasUrl || typeof postGasJson !== 'function') {
    return Promise.resolve({ ok: false, data: null, networkError: false });
  }
  showToast('⏳ 구글 시트로 엑셀 데이터를 일괄 전송 중입니다...');

  return postGasJson(
    {
      action: 'saveExcelBatch',
      slotCapacity: slotCapacity,
      members: Array.isArray(members) ? members : [],
      roster: Array.isArray(roster) ? roster : []
    },
    { url: reqGasUrl }
  ).then(res => {
    if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl)) return res;

    if (res && res.ok) {
      if (res.data && res.data.slotCapacity) {
        slotCapacity = Math.min(20, Math.max(1, parseInt(res.data.slotCapacity, 10) || slotCapacity));
        safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
      }
      showToast('🟢 구글 시트 [봉사자 정보]·[봉사자 순번] 및 정원 설정이 안전하게 반영되었습니다!');
      fetchGasData(true);
    } else if (!(res && res.data && res.data.code === 'AUTH_REQUIRED')) {
      showToast(`⚠️ 엑셀 시트 반영 실패: ${(res && res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
    }
    return res;
  }).catch(() => {
    return { ok: false, data: { status: 'error', code: 'NETWORK_ERROR', message: '네트워크 연결 상태를 확인해 주세요.' }, networkError: true };
  });
}

function syncMembersToGas(mList) {
  if (typeof postGasAction !== 'function') {
    return Promise.resolve({ ok: false, data: null, networkError: false });
  }
  return postGasAction({ action: 'saveMembers', members: Array.isArray(mList) ? mList : [] });
}

function syncRosterToGas(rList) {
  const reqGasUrl = _getSyncActiveGasUrl();
  if (typeof postGasAction !== 'function') {
    return Promise.resolve({ ok: false, data: null, networkError: false });
  }
  return postGasAction(
    {
      action: 'saveRoster',
      slotCapacity: slotCapacity,
      roster: Array.isArray(rList) ? rList : []
    },
    { url: reqGasUrl }
  ).then(res => {
    if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl)) return res;
    if (res && res.ok && res.data && res.data.slotCapacity) {
      slotCapacity = Math.min(20, Math.max(1, parseInt(res.data.slotCapacity, 10) || slotCapacity));
      safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
    }
    return res;
  });
}

function triggerSetupSheetsFromUI() {
  const reqGasUrl = _getSyncActiveGasUrl();
  if (!reqGasUrl) {
    showToast('먼저 Apps Script 웹 앱 URL을 등록해 주세요.');
    return Promise.resolve({ ok: false, data: null, networkError: false });
  }
  if (_isSettingUpSheets || typeof postGasJson !== 'function') {
    return Promise.resolve({ ok: false, data: null, networkError: false });
  }

  _isSettingUpSheets = true;
  showToast('⏳ 표준 5대 탭 자동 구성을 진행 중입니다...');
  return postGasJson(
    { action: 'setupStandardSheets', slotCapacity: slotCapacity },
    { url: reqGasUrl }
  ).then(res => {
    if (!_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl)) return res;

    if (res && res.ok) {
      showToast('🎉 표준 5대 탭 구성이 완료되었습니다.');
      fetchGasData(true);
    } else if (!(res && res.data && res.data.code === 'AUTH_REQUIRED')) {
      showToast(`⚠️ 탭 구성 실패: ${(res && res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
    }
    return res;
  }).catch(() => {
    if (_isSameSyncGasUrl(_getSyncActiveGasUrl(), reqGasUrl)) {
      showToast('⚠️ 탭 구성 요청 중 통신 오류가 발생했습니다.');
    }
    return { ok: false, data: { status: 'error', code: 'NETWORK_ERROR', message: '네트워크 연결 상태를 확인해 주세요.' }, networkError: true };
  }).finally(() => {
    _isSettingUpSheets = false;
  });
}
