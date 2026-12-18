// =============================================================
// [PWA 자가치유(Auto-Healing), 설치 배너, 환경 감지 및 히스토리 제어]
// 3-1단계 전체 수정본 (생략 없음 · final_critical_audit.md 3번 반영)
// 의존성: js/state-utils.js(safeStorage, showToast, openModal, closeModal,
//                           GGUMBIT_MODAL_IDS, consumeSuppressedCloseModalPopstate),
//         js/api-gas-core.js(getAdminToken, clearAdminToken, adminLogoutViaGas - 런타임 호출),
//         js/views-admin.js(clearTimeSlotsDirty, clearBasicSettingsDirty - 런타임 호출),
//         js/sos-engine.js(renderSosFloatingBanner - 런타임 호출),
//         js/views-roster-profile.js(updateUserBadgeUI - 런타임 호출),
//         js/app.js(showTab - 런타임 호출)
//
// [3-1단계 반영 사항]
// 1. ③번 해결: initUrlParameters()에서 유효한 ?lib=... 쿼리를 제거하지 않고 유지/정규화하여
//    iOS Safari [홈 화면에 추가] 및 브라우저 북마크 실행 시 시트 연동 유실 원천 차단
// 2. 공용 URL 쿼리 헬퍼 추가: encodeLibParam(), clearSchoolUrlQuery(), syncBrowserUrlWithGas()
//    (3-2단계 js/api-gas-sync.js의 executeDisconnectConfirmed / saveGasUrlFromSettings 연동용)
// 3. 파라미터 없이 접속해도 기존 연동 시트가 있으면 ?lib=...를 주소창에 반영하고,
//    동일 학교 재방문 시 불필요한 연결 토스트 반복 출력 방지
// 4. 비관리자 토스트 필터('동기화')에 가려지던 자동 연결 안내 문구 개선 및 iPadOS 13+ 감지 보강
// =============================================================

let deferredInstallPrompt = null;
let lastBackPressedTime = 0;
let _currentManifestBlobUrl = null;
let _currentManifestHref = '';
let _currentManifestJson = '';

// -------------------------------------------------------------
// 1. 실행 환경 감지 및 Apps Script URL 검증/정규화
// -------------------------------------------------------------
function isKakaoTalkBrowser() {
  return /KAKAOTALK/i.test(navigator.userAgent || '');
}

function isIosDevice() {
  const ua = navigator.userAgent || '';
  const isClassicIos = /iPad|iPhone|iPod/.test(ua);
  const isIpadOs = /Macintosh/.test(ua) && Number(navigator.maxTouchPoints || 0) > 1;
  return (isClassicIos || isIpadOs) && !window.MSStream;
}

function isStandaloneApp() {
  return (
    (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true
  );
}

// Apps Script 웹 앱 URL 유효성 검증 (공백·비정상 프로토콜·도메인 위장 차단)
function isValidGasUrl(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed || !/^https:\/\/script\.google\.com\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname === 'script.google.com';
  } catch (e) {
    return false;
  }
}

// 비교용 URL 정규화 (쿼리·해시·앞뒤 공백 및 끝 슬래시 제거)
function normalizeGasUrlKey(url) {
  return String(url || '').split('#')[0].split('?')[0].trim().replace(/\/+$/, '');
}

// 현재 앱의 절대 기본 URL 반환 (file:// 등 origin이 'null'인 환경 방어)
function getAppBaseUrl() {
  try {
    if (window.location.origin && window.location.origin !== 'null') {
      return window.location.origin + window.location.pathname;
    }
    const raw = String(window.location.href || '').split('#')[0].split('?')[0];
    if (/^https?:\/\//i.test(raw)) return raw;
  } catch (e) {}
  return '';
}

// -------------------------------------------------------------
// 2. 학교 전환·신규 연동 시 미전송 대기 큐 및 이전 학교 캐시 분리 유틸리티
// -------------------------------------------------------------
function clearPendingSyncQueues() {
  safeStorage.removeItem('lib_pending_overrides');
  safeStorage.removeItem('lib_pending_attendance');
  window._latestServerOverrides = null;
  window._sosMemoryGuard = {};
  window._sosCacheMemory = {};
  window._knownSubstitutes = {};
  window._sosBootSyncedOnce = false;
  window._pendingOverridesInFlight = {};
  window._pendingAttendanceInFlight = {};
  if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
}

function resetSchoolContextForSwitch() {
  clearPendingSyncQueues();

  // 단독 호출 시에도 이전 학교 관리자 세션 토큰이 남지 않도록 서버 폐기 후 로컬 삭제
  const prevSchoolUrl = String(
    (typeof gasApiUrl !== 'undefined' && gasApiUrl) ||
    safeStorage.getItem('lib_gas_url') ||
    safeStorage.getItem('lib_last_gas_url') ||
    ''
  ).trim();
  const staleToken = (typeof getAdminToken === 'function') ? getAdminToken() : '';
  if (prevSchoolUrl && staleToken && typeof adminLogoutViaGas === 'function') {
    adminLogoutViaGas(prevSchoolUrl, staleToken);
  }
  if (typeof clearAdminToken === 'function') {
    clearAdminToken();
  } else {
    try {
      sessionStorage.removeItem('lib_admin_token');
      sessionStorage.removeItem('lib_admin_token_exp');
    } catch (e) {}
  }

  // 진행 중이던 이전 학교 요청의 지연 응답 무효화
  window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;

  // 이전 학교 캐시·시트 메타데이터·설정·편집 보호 플래그·본인 등록 정보 제거 (타 학교 혼입 방지)
  const keysToRemove = [
    'lib_connected_sheet_url',
    'lib_connected_sheet_id',
    'lib_cache_members',
    'lib_cache_roster',
    'lib_cache_overrides',
    'lib_cache_attendance',
    'lib_org_name',
    'lib_admin_name',
    'lib_admin_id',
    'lib_admin_pw',
    'lib_cycle_type',
    'lib_slot_capacity',
    'lib_operating_days',
    'lib_auto_holidays',
    'lib_cycle_base_date',
    'lib_cycle_base_week',
    'lib_time_slots',
    'lib_time_slots_dirty',
    'lib_basic_settings_dirty',
    'lib_my_name',
    'lib_my_phone_last4'
  ];
  keysToRemove.forEach(k => safeStorage.removeItem(k));

  // 이전 학교의 시간대·기본 설정 dirty 보호 플래그(메모리 포함) 일괄 해제
  if (typeof clearTimeSlotsDirty === 'function') {
    clearTimeSlotsDirty();
  } else {
    window._timeSlotsDirty = false;
    window._timeSlotsDirtyAt = 0;
    window._timeSlotsDirtySig = '';
  }
  if (typeof clearBasicSettingsDirty === 'function') {
    clearBasicSettingsDirty();
  } else {
    window._basicSettingsEditingDirty = false;
    window._basicSettingsPendingDirty = false;
    window._basicSettingsPendingDirtyAt = 0;
    window._basicSettingsPendingDirtySig = '';
  }

  // app.js의 loadStoredCache() 이후 호출되므로 전역 메모리 상태도 즉시 기본값으로 초기화
  if (typeof connectedSheetUrl !== 'undefined') connectedSheetUrl = '';
  if (typeof connectedSheetId !== 'undefined') connectedSheetId = '';
  if (typeof orgName !== 'undefined') orgName = '꿈빛도서관';
  if (typeof adminName !== 'undefined') adminName = '사서교사';
  if (typeof adminId !== 'undefined') adminId = 'admin';
  if (typeof adminPw !== 'undefined') adminPw = 'admin1234';
  if (typeof isAdminLoggedIn !== 'undefined') isAdminLoggedIn = false;
  if (typeof cycleType !== 'undefined') cycleType = '2주';
  if (typeof slotCapacity !== 'undefined') slotCapacity = 2;
  if (typeof operatingDays !== 'undefined') operatingDays = ['월', '화', '수', '목', '금'];
  if (typeof autoHolidaysClose !== 'undefined') autoHolidaysClose = true;
  if (typeof cycleBaseDate !== 'undefined') cycleBaseDate = '2026-03-02';
  if (typeof cycleBaseWeek !== 'undefined') cycleBaseWeek = 1;
  if (typeof timeSlots !== 'undefined') {
    timeSlots = [
      { id: 't_1', name: '오전 1차', startTime: '08:30', endTime: '10:30' },
      { id: 't_2', name: '오전 2차', startTime: '10:30', endTime: '12:30' }
    ];
  }
  if (typeof membersData !== 'undefined') membersData = [];
  if (typeof rosterData !== 'undefined') rosterData = [];
  if (typeof overrideLog !== 'undefined') overrideLog = {};
  if (typeof attendanceLog !== 'undefined') attendanceLog = {};
  if (typeof serverTodayKst !== 'undefined') serverTodayKst = '';
  if (typeof myVolunteerName !== 'undefined') myVolunteerName = '';
  if (typeof rosterFilterWeek !== 'undefined') rosterFilterWeek = 0;
  if (typeof activeEditingSlotId !== 'undefined') activeEditingSlotId = null;

  // 이전 학교 UI 흔적 정리
  const connCard = document.getElementById('connectedSheetCard');
  if (connCard) connCard.classList.add('hidden');
  const shareCard = document.getElementById('dedicatedSchoolShareCard');
  if (shareCard) shareCard.classList.add('hidden');
  const shareInput = document.getElementById('dedicatedShareUrlInput');
  if (shareInput) shareInput.value = '';
  const admNameIn = document.getElementById('cfgAdminNameInput');
  if (admNameIn) admNameIn.value = '사서교사';
  const admIdIn = document.getElementById('cfgAdminIdInput');
  if (admIdIn) admIdIn.value = 'admin';
  const admPwIn = document.getElementById('cfgAdminPwInput');
  if (admPwIn) admPwIn.value = '';
  const admBtnText = document.getElementById('adminHeaderBtnText');
  if (admBtnText) admBtnText.textContent = '관리자';
  if (typeof updateUserBadgeUI === 'function') updateUserBadgeUI();
}

// -------------------------------------------------------------
// 3. PWA 매니페스트 자가치유 (절대 start_url/scope + Blob URL 우선, data: 폴백)
// -------------------------------------------------------------
function updateDynamicPwaManifest() {
  const manifestEl = document.getElementById('pwaManifestLink');
  if (!manifestEl) return;

  const currentGas = String(
    (typeof gasApiUrl !== 'undefined' && gasApiUrl) ||
    safeStorage.getItem('lib_gas_url') ||
    ''
  ).trim();
  const baseUrl = getAppBaseUrl();
  const scopeUrl = baseUrl ? baseUrl.replace(/[^/]*$/, '') : '';

  let targetStartUrl = baseUrl || '.';
  if (isValidGasUrl(currentGas)) {
    const encodedLib = encodeLibParam(currentGas);
    if (encodedLib) {
      targetStartUrl = baseUrl ? `${baseUrl}?lib=${encodedLib}` : `./?lib=${encodedLib}`;
    }
  }

  const dynamicManifest = {
    name: '꿈빛',
    short_name: '꿈빛',
    start_url: targetStartUrl,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#f59e0b',
    icons: [
      {
        src: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'><rect width='192' height='192' rx='42' fill='%23f59e0b'/><path d='M44 64c14-8 34-8 52 4v72c-18-12-38-12-52-4V64zm104 0c-14-8-34-8-52 4v72c18-12 38-12 52-4V64z' fill='%23ffffff'/></svg>",
        sizes: '192x192',
        type: 'image/svg+xml'
      }
    ]
  };

  // HTTP(S) 환경에서는 동일 출처 절대 id/scope를 명시해 학교별 설치 충돌과 경로 유실을 방지
  if (baseUrl) {
    dynamicManifest.id = targetStartUrl;
    if (scopeUrl) dynamicManifest.scope = scopeUrl;
  }

  const jsonStr = JSON.stringify(dynamicManifest);
  if (jsonStr === _currentManifestJson && _currentManifestHref) {
    if (manifestEl.getAttribute('href') !== _currentManifestHref) {
      manifestEl.setAttribute('href', _currentManifestHref);
    }
    return;
  }

  const prevBlobUrl = _currentManifestBlobUrl;
  let manifestHref = '';

  if (typeof Blob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    try {
      const blob = new Blob([jsonStr], { type: 'application/manifest+json;charset=utf-8' });
      const newBlobUrl = URL.createObjectURL(blob);
      _currentManifestBlobUrl = newBlobUrl;
      manifestHref = newBlobUrl;
    } catch (e) {
      _currentManifestBlobUrl = null;
    }
  }

  if (!manifestHref) {
    manifestHref = 'data:application/manifest+json;charset=utf-8,' + encodeURIComponent(jsonStr);
  }

  _currentManifestJson = jsonStr;
  _currentManifestHref = manifestHref;
  manifestEl.setAttribute('href', manifestHref);

  // 이전 Blob URL은 브라우저가 새 매니페스트를 읽은 뒤 안전하게 해제
  if (prevBlobUrl && prevBlobUrl !== manifestHref && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    setTimeout(() => {
      try { URL.revokeObjectURL(prevBlobUrl); } catch (e) {}
    }, 3000);
  }
}

// -------------------------------------------------------------
// 4. URL 파라미터(?lib=...) 인코딩·디코딩·유지·해제 및 학교 전환 보호
// -------------------------------------------------------------

// GAS 웹 앱 URL을 URL 안전한 ?lib= 쿼리 값(URI 인코딩된 Base64)으로 변환
function encodeLibParam(url) {
  const trimmed = String(url || '').trim();
  if (!isValidGasUrl(trimmed)) return '';
  try {
    return encodeURIComponent(btoa(trimmed));
  } catch (e) {
    return '';
  }
}

// ?lib= / ?gas= 파라미터를 원본 https:// URL로 복원
function decodeLibParam(param) {
  const raw = String(param || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;

  const candidates = [raw];
  try {
    const unescaped = decodeURIComponent(raw).trim();
    if (unescaped && unescaped !== raw) candidates.push(unescaped);
  } catch (e) {}

  for (const cand of candidates) {
    if (/^https?:\/\//i.test(cand)) return cand;
    try {
      // 쿼리 전달 중 '+'가 공백으로 변형된 경우와 URL-safe Base64도 안전하게 복원
      const normalized = cand.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
      const decoded = atob(padded).trim();
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch (e) {}
  }

  return '';
}

// history.replaceState 호출 시 기존 appPage/tab/modalId 상태를 손실 없이 보존
function _getPreservedHistoryState() {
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

// 주소창에서 학교 연동 쿼리(?lib=, ?gas=)만 안전하게 제거 (다른 파라미터·해시·히스토리 상태 보존)
// - 연동 해제(executeDisconnectConfirmed) 시 { force: true }로 호출해 새로고침 자동 재연결 방지
function clearSchoolUrlQuery(options = {}) {
  try {
    if (!options.force && isKakaoTalkBrowser()) return;
    if (!window.location.origin || window.location.origin === 'null') return;
    if (!window.location.search) return;

    const baseUrl = getAppBaseUrl();
    if (!baseUrl) return;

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
      window.history.replaceState(_getPreservedHistoryState(), document.title, nextUrl);
    }
  } catch (e) {}
}

// 주소창에 현재 학교의 정규 ?lib=... 쿼리를 유지/갱신 (iOS 홈 화면 추가·북마크 연동 유실 방지)
// - saveGasUrlFromSettings() 등 명시적 변경 시 { force: true, clearWhenInvalid: true }로 호출 가능
function syncBrowserUrlWithGas(gasUrl, options = {}) {
  try {
    if (!options.force && isKakaoTalkBrowser()) return;
    if (!window.location.origin || window.location.origin === 'null') return;

    const cleanGas = String(gasUrl || '').trim();
    if (!isValidGasUrl(cleanGas)) {
      if (options.clearWhenInvalid) clearSchoolUrlQuery(options);
      return;
    }

    const encodedLib = encodeLibParam(cleanGas);
    if (!encodedLib) return;

    const baseUrl = getAppBaseUrl();
    if (!baseUrl) return;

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
      window.history.replaceState(_getPreservedHistoryState(), document.title, nextUrl);
    }
  } catch (e) {}
}

function initUrlParameters() {
  try {
    const urlParams = new URLSearchParams(window.location.search || '');
    const libParam = urlParams.get('lib') || urlParams.get('gas');

    if (libParam && libParam.trim()) {
      const decoded = decodeLibParam(libParam).trim();
      if (isValidGasUrl(decoded)) {
        const prevActiveUrl = String(
          (typeof gasApiUrl !== 'undefined' && gasApiUrl) ||
          safeStorage.getItem('lib_gas_url') ||
          ''
        ).trim();
        const prevLastUrl = String(safeStorage.getItem('lib_last_gas_url') || '').trim();
        const prevComparable = normalizeGasUrlKey(prevActiveUrl || prevLastUrl);
        const nextNormalized = normalizeGasUrlKey(decoded);
        const isDifferentSchool = !!(prevComparable && prevComparable !== nextNormalized);
        const wasDisconnected = !normalizeGasUrlKey(prevActiveUrl);

        if (isDifferentSchool) {
          // A학교 -> B학교 전환 시(연동 해제 후 전환 포함) 이전 캐시·대기 큐·세션 토큰 완전 초기화
          resetSchoolContextForSwitch();
        } else if (wasDisconnected) {
          // 미연동 상태에서 새로 연결될 때도 잔류 대기 큐가 새 시트로 전송되지 않도록 정리
          clearPendingSyncQueues();
        }

        if (typeof gasApiUrl !== 'undefined') gasApiUrl = decoded;
        safeStorage.setItem('lib_gas_url', decoded);
        safeStorage.setItem('lib_last_gas_url', decoded);
        const inEl = document.getElementById('cfgGasUrlInput');
        if (inEl) inEl.value = decoded;

        // iOS Safari 홈 화면 추가 및 북마크 시 연동 키 유실을 막기 위해 ?lib=... 유지/정규화
        syncBrowserUrlWithGas(decoded);

        // 동일 학교 재방문(홈 화면 앱 실행 등) 시에는 매번 연결 토스트를 띄우지 않음
        if (isDifferentSchool) {
          showToast('🔄 다른 학교 시트 링크가 감지되어 이전 캐시와 대기 큐를 초기화하고 새로 연결했습니다.');
        } else if (wasDisconnected) {
          showToast('🔗 학교 전용 시트 연동 키가 감지되어 자동 적용되었습니다.');
        }
      } else {
        // 유효하지 않은 파라미터는 제거해 새로고침마다 오류 토스트가 반복되지 않도록 정리
        clearSchoolUrlQuery();
        showToast('⚠️ 유효하지 않은 학교 시트 연동 링크입니다. URL을 확인해 주세요.');
      }
    } else {
      // 파라미터 없이 접속해도 기존 연동 시트가 있다면 ?lib=...를 주소창에 반영해 iOS 홈 화면 추가 보호
      const existingGasUrl = String(
        (typeof gasApiUrl !== 'undefined' && gasApiUrl) ||
        safeStorage.getItem('lib_gas_url') ||
        ''
      ).trim();
      if (isValidGasUrl(existingGasUrl)) {
        syncBrowserUrlWithGas(existingGasUrl);
      }
    }
  } catch (e) {}

  updateDynamicPwaManifest();
}

// -------------------------------------------------------------
// 5. 모바일 하드웨어 뒤로가기(popstate) 모달·탭·종료 방어
// -------------------------------------------------------------
function _getNavModalIdList() {
  if (typeof GGUMBIT_MODAL_IDS !== 'undefined' && Array.isArray(GGUMBIT_MODAL_IDS)) {
    return GGUMBIT_MODAL_IDS;
  }
  return [
    'iosInstallGuideModal', 'qrCodeModal', 'manualModal', 'resetModal',
    'disconnectModal', 'substituteAcceptModal', 'substituteRequestModal',
    'membersModal', 'scheduleAssignmentModal', 'adminLoginModal', 'coverModal'
  ];
}

function initNavigationHistory() {
  try {
    // history.state가 없거나 빈 객체({})인 경우 기본 메인 탭 상태로 정규화 (URL 쿼리 보존)
    if (!history.state || !history.state.appPage) {
      const initialTab = (typeof currentActiveTab !== 'undefined' && currentActiveTab) ? currentActiveTab : 'today';
      history.replaceState({ appPage: 'main', tab: initialTab }, document.title);
    }
  } catch (e) {}

  if (window._ggumbitNavHistoryBound) return;
  window._ggumbitNavHistoryBound = true;

  window.addEventListener('popstate', function () {
    try {
      // closeModal()의 자체 history.back()으로 발생한 비동기 popstate는 1회 안전하게 무시
      // (관리자 로그인 직후 today 튕김, 연동 해제 직후 종료 토스트 덮어쓰기 등 원천 차단)
      if (typeof consumeSuppressedCloseModalPopstate === 'function' && consumeSuppressedCloseModalPopstate()) {
        return;
      }

      const activeModals = _getNavModalIdList();
      for (const mId of activeModals) {
        const m = document.getElementById(mId);
        if (m && !m.classList.contains('hidden') && m.style.display !== 'none') {
          if (typeof closeModal === 'function') closeModal(mId, false);
          return;
        }
      }

      if (typeof currentActiveTab !== 'undefined' && currentActiveTab !== 'today') {
        if (typeof showTab === 'function') showTab('today', false);
        return;
      }

      const now = Date.now();
      if (now - lastBackPressedTime < 2000) {
        return;
      }
      lastBackPressedTime = now;
      if (typeof showToast === 'function') {
        showToast('뒤로 가기를 한 번 더 누르면 종료됩니다.');
      }
      try {
        history.pushState({ appPage: 'main', tab: 'today' }, document.title);
      } catch (err) {}
    } catch (err) {
      console.error('popstate handler error:', err);
    }
  });
}

// -------------------------------------------------------------
// 6. PWA 홈 화면 설치 배너 및 프롬프트 엔진
// -------------------------------------------------------------
function initPwaInstallEngine() {
  if (!window._ggumbitPwaPromptBound) {
    window._ggumbitPwaPromptBound = true;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      renderPwaInstallBanner();
    });
  }

  renderPwaInstallBanner();
}

function renderPwaInstallBanner() {
  const banner = document.getElementById('pwaInstallBanner');
  if (!banner) return;

  if (isStandaloneApp()) {
    banner.classList.add('hidden');
    return;
  }

  if (isKakaoTalkBrowser()) {
    banner.className = 'rounded-2xl border border-amber-300 bg-amber-50/90 p-4 sm:p-5 shadow-xs space-y-2';
    banner.innerHTML = `
      <div class="flex items-start space-x-3">
        <span class="w-9 h-9 rounded-xl bg-amber-400 text-amber-950 flex items-center justify-center text-sm font-bold shrink-0 mt-0.5">
          <i class="fa-solid fa-comment"></i>
        </span>
        <div class="flex-grow">
          <h4 class="font-extrabold text-xs sm:text-sm text-amber-950">카카오톡 화면 안에서 열려 있습니다</h4>
          <p class="text-[11px] text-amber-900 mt-0.5 leading-relaxed">
            스마트폰 홈 화면에 진짜 앱으로 설치하시려면 <b>우측 상단 메뉴(⋮ 또는 전체)</b>를 누르고 <b>[다른 브라우저로 열기]</b>를 선택해 주세요.
          </p>
        </div>
      </div>
    `;
    banner.classList.remove('hidden');
    return;
  }

  banner.className = 'rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 via-white to-amber-50/40 p-4 sm:p-5 shadow-xs';
  banner.innerHTML = `
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="flex items-center space-x-3">
        <div class="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center text-lg shadow-xs shrink-0">
          <i class="fa-solid fa-book-open-reader"></i>
        </div>
        <div>
          <div class="flex items-center space-x-1.5">
            <h4 class="font-extrabold text-xs sm:text-sm text-slate-900">[꿈빛]을 스마트폰 홈 화면에 추가하세요!</h4>
            <span class="text-[10px] font-bold px-1.5 py-0.2 bg-amber-100 text-amber-800 rounded">추천</span>
          </div>
          <p class="text-[11px] text-slate-500 mt-0.5">주소창 없이 전체화면으로 열리며, 우리 학교 시트 연동이 유지됩니다.</p>
        </div>
      </div>
      <button type="button" onclick="handlePwaInstallButtonClick()" class="w-full sm:w-auto px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white font-extrabold rounded-xl text-xs transition-all shadow-xs flex items-center justify-center space-x-1.5 shrink-0">
        <i class="fa-solid fa-mobile-screen-button"></i>
        <span>홈 화면에 추가하기</span>
      </button>
    </div>
  `;
  banner.classList.remove('hidden');
}

function handlePwaInstallButtonClick() {
  if (deferredInstallPrompt) {
    try {
      deferredInstallPrompt.prompt();
      deferredInstallPrompt.userChoice.then((choiceResult) => {
        if (choiceResult && choiceResult.outcome === 'accepted') {
          showToast('🎉 꿈빛 앱이 홈 화면에 성공적으로 추가되었습니다!');
          const banner = document.getElementById('pwaInstallBanner');
          if (banner) banner.classList.add('hidden');
        }
        deferredInstallPrompt = null;
      }).catch(() => {
        deferredInstallPrompt = null;
      });
    } catch (e) {
      deferredInstallPrompt = null;
    }
    return;
  }

  if (isIosDevice()) {
    openModal('iosInstallGuideModal');
    return;
  }

  showToast('브라우저 우측 상단 메뉴(⋮)에서 [홈 화면에 추가] 또는 [앱 설치]를 선택해 주세요.');
}
