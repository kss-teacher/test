// =============================================================
// [관리자 뷰 v2.0: 서버 토큰 인증, 설정 보호, 시간대 단독 저장, 명부/배정/초기화]
// 전체 수정본 (생략 없음 · 초기 관리자 계정 admin / 3117 반영)
// 의존성: js/state-utils.js(safeStorage, escapeHtml, getKoreaTodayStr, showToast, openModal, closeModal, normalizeTimeStr),
//         js/api-gas-core.js(adminLoginViaGas, adminLogoutViaGas, clearAdminToken,
//                            clearLegacyStoredPassword, saveAdminAccountViaGas, postGasJson),
//         js/api-gas-sync.js(fetchGasData, syncMembersToGas, syncRosterToGas),
//         js/views-today.js(_escJsAttr, renderTodaySlots - 런타임 호출),
//         js/views-calendar.js(renderCalendar - 런타임 호출),
//         js/views-roster-profile.js(renderRosterTable, renderMyTab - 런타임 호출),
//         js/app.js(showTab, renderAllViews - 런타임 호출)
//
// [반영된 선택 보완 사항 및 변경 내용]
// 1. handleAdminHeaderButtonClick() 로그아웃 시 clearTimeSlotsDirty() 호출 및
//    진행 중이던 저장 시퀀스 무효화로 로그아웃 직후 공개 시간대 동기화 보류 방지
// 2. saveBasicSettingsFromUI()에서 영구 서버 거부(AUTH_REQUIRED·INVALID_INPUT 등) 시
//    대기 플래그 해제 및 이전 기본 설정(prevBasicCfg) 롤백 + 서버 재조회 수행
// 3. saveTimeSlotsOnlyToGas()가 syncTimeSlotsToGas()의 무조건 clearTimeSlotsDirty()를
//    거치지 않고 postGasJson()으로 스냅샷을 직접 전송하며, saveSeq 및 시그니처 일치
//    검증으로 연속 수정 경합·조기 해제·중복 오류 토스트를 원천 차단
// 4. executeAdminLogin()의 미연동 기본 계정 폴백 및 안내 문구를 admin / 3117로 초기화
// =============================================================

let scheduleAssignActiveWeek = 1;
let isAdminLoggingIn = false;
let isAdminAccountSaving = false;
let isBasicSettingsSaving = false;
let isResettingSemester = false;

const TIME_SLOTS_DIRTY_KEY = 'lib_time_slots_dirty';
const TIME_SLOTS_DIRTY_TTL_MS = 10 * 60 * 1000;
const BASIC_SETTINGS_DIRTY_KEY = 'lib_basic_settings_dirty';
const BASIC_SETTINGS_DIRTY_TTL_MS = 10 * 60 * 1000;

const _BASIC_SETTINGS_FIELD_IDS = [
  'cfgOrgNameInput',
  'cfgCycleTypeSelect',
  'cfgSlotCapacityInput',
  'cfgAutoHolidaysCheck',
  'cfgCycleBaseDateInput',
  'cfgCycleBaseWeekSelect'
];

// -------------------------------------------------------------
// 0. 공통 헬퍼 (URL, 오류 판별, 이스케이프, dirty 상태 관리)
// -------------------------------------------------------------
function _getActiveAdminGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

function _isPermanentAdminRejection(res) {
  if (!res || res.ok || res.networkError) return false;
  const code = res.data && res.data.code;
  return code !== 'LOCK_BUSY';
}

function _isUnknownActionResponse(res) {
  if (!res || res.ok || !res.data) return false;
  const code = String(res.data.code || '');
  const msg = String(res.data.message || '');
  return code === 'UNKNOWN_ACTION' || msg.indexOf('Unknown POST action') !== -1;
}

// 인라인 JS 문자열(onclick/onchange 등) 안전 이스케이프 헬퍼
function _escAdminAttr(val) {
  if (typeof _escJsAttr === 'function') return _escJsAttr(val);
  const jsEscaped = String(val == null ? '' : val)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
  return escapeHtml(jsEscaped);
}

function _ensureAdminAccess() {
  if (typeof isAdminLoggedIn !== 'undefined' && isAdminLoggedIn) return true;
  if (typeof openModal === 'function') openModal('adminLoginModal');
  return false;
}

// 시간대 정규화 시그니처 생성 (js/api-gas-sync.js의 normalizedSlots 규칙과 동일)
function getTimeSlotsSignature(slots) {
  if (!Array.isArray(slots)) return '[]';
  const normalized = slots
    .filter(s => s && typeof s === 'object' && (s.name || s.startTime))
    .map((s, idx) => ({
      name: String(s.name || `시간대 ${idx + 1}`).trim(),
      startTime: normalizeTimeStr(s.startTime || ''),
      endTime: normalizeTimeStr(s.endTime || '')
    }))
    .filter(s => s.startTime);
  return JSON.stringify(normalized);
}

// 시간대 미확인 변경(dirty) 상태 조회 (메모리 우선, safeStorage 폴백)
function readTimeSlotsDirtyState() {
  if (window._timeSlotsDirty && window._timeSlotsDirtyAt) {
    return { ts: Number(window._timeSlotsDirtyAt) || 0, sig: window._timeSlotsDirtySig || '' };
  }
  try {
    const raw = safeStorage.getItem(TIME_SLOTS_DIRTY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.ts) {
      return { ts: Number(parsed.ts) || 0, sig: String(parsed.sig || '') };
    }
  } catch (e) {}
  return null;
}

// 시간대 로컬 변경 보호 플래그 활성화 (시트 연동 상태에서만 기록)
function markTimeSlotsDirty() {
  if (!_getActiveAdminGasUrl()) return;
  const ts = Date.now();
  const sig = getTimeSlotsSignature(timeSlots);
  window._timeSlotsDirty = true;
  window._timeSlotsDirtyAt = ts;
  window._timeSlotsDirtySig = sig;
  try {
    safeStorage.setItem(TIME_SLOTS_DIRTY_KEY, JSON.stringify({ ts, sig }));
  } catch (e) {}
}

// 시간대 로컬 변경 보호 플래그 해제 (서버 일치 확인·로그아웃·연동 해제·전환 시 호출)
function clearTimeSlotsDirty() {
  window._timeSlotsDirty = false;
  window._timeSlotsDirtyAt = 0;
  window._timeSlotsDirtySig = '';
  try {
    safeStorage.removeItem(TIME_SLOTS_DIRTY_KEY);
  } catch (e) {}
}

// 폴링 수신 시 로컬 시간대 편집·미반영 변경 보호 여부 판별 (js/api-gas-sync.js 연동)
function isTimeSlotsProtectedFromSync(serverSlots) {
  if (typeof activeEditingSlotId !== 'undefined' && activeEditingSlotId !== null) {
    return true;
  }

  const dirty = readTimeSlotsDirtyState();
  if (!dirty || !dirty.ts) return false;

  if (Array.isArray(serverSlots) && serverSlots.length > 0) {
    const serverSig = getTimeSlotsSignature(serverSlots);
    const localSig = dirty.sig || getTimeSlotsSignature(timeSlots);
    if (serverSig === localSig) {
      clearTimeSlotsDirty();
      return false;
    }
  }

  if (Date.now() - dirty.ts < TIME_SLOTS_DIRTY_TTL_MS) {
    return true;
  }

  clearTimeSlotsDirty();
  return false;
}

// 기본 설정(도서관명·운영 주기·정원·요일·휴관·기준일) 시그니처 생성
function getBasicSettingsSignature(cfg) {
  const src = cfg || {
    libraryName: orgName,
    cycleType,
    slotCapacity,
    operatingDays,
    autoHolidaysClose,
    cycleBaseDate,
    cycleBaseWeek
  };
  const days = Array.isArray(src.operatingDays)
    ? src.operatingDays.map(d => String(d || '').trim()).filter(Boolean).sort()
    : [];
  return JSON.stringify({
    libraryName: String(src.libraryName || '').trim(),
    cycleType: String(src.cycleType || '2주').trim(),
    slotCapacity: Math.min(20, Math.max(1, parseInt(src.slotCapacity, 10) || 2)),
    operatingDays: days,
    autoHolidaysClose: !(src.autoHolidaysClose === false || src.autoHolidaysClose === 'false'),
    cycleBaseDate: String(src.cycleBaseDate || '2026-03-02').trim(),
    cycleBaseWeek: Math.min(4, Math.max(1, parseInt(src.cycleBaseWeek, 10) || 1))
  });
}

function _readBasicSettingsPendingDirtyState() {
  if (window._basicSettingsPendingDirty && window._basicSettingsPendingDirtyAt) {
    return {
      ts: Number(window._basicSettingsPendingDirtyAt) || 0,
      sig: String(window._basicSettingsPendingDirtySig || '')
    };
  }
  try {
    const raw = safeStorage.getItem(BASIC_SETTINGS_DIRTY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.ts) {
      return { ts: Number(parsed.ts) || 0, sig: String(parsed.sig || '') };
    }
  } catch (e) {}
  return null;
}

// 사용자가 [3. 기본 설정] 폼을 편집 중(미저장)으로 표시
function markBasicSettingsDirty() {
  window._basicSettingsEditingDirty = true;
}

// [💾 저장] 후 서버 반영 대기 중(10분 보호 창)으로 표시
function markBasicSettingsPendingDirty() {
  if (!_getActiveAdminGasUrl()) return;
  const ts = Date.now();
  const sig = getBasicSettingsSignature();
  window._basicSettingsPendingDirty = true;
  window._basicSettingsPendingDirtyAt = ts;
  window._basicSettingsPendingDirtySig = sig;
  try {
    safeStorage.setItem(BASIC_SETTINGS_DIRTY_KEY, JSON.stringify({ ts, sig }));
  } catch (e) {}
}

function clearBasicSettingsPendingDirty() {
  window._basicSettingsPendingDirty = false;
  window._basicSettingsPendingDirtyAt = 0;
  window._basicSettingsPendingDirtySig = '';
  try {
    safeStorage.removeItem(BASIC_SETTINGS_DIRTY_KEY);
  } catch (e) {}
}

// 기본 설정 편집·대기 상태 일괄 해제 (로그아웃/연동 해제/학교 전환/로그인 직후)
function clearBasicSettingsDirty() {
  window._basicSettingsEditingDirty = false;
  clearBasicSettingsPendingDirty();
}

// 폼이 편집 중이거나 미확인 저장 대기 중인지 반환 (js/app.js renderAllViews 연동)
function isBasicSettingsDirty() {
  if (window._basicSettingsEditingDirty) return true;
  const pending = _readBasicSettingsPendingDirtyState();
  if (!pending || !pending.ts) return false;
  if (Date.now() - pending.ts < BASIC_SETTINGS_DIRTY_TTL_MS) return true;
  clearBasicSettingsPendingDirty();
  return false;
}

// 폴링 수신 시 기본 설정 덮어쓰기 보호 여부 판별
function isBasicSettingsProtectedFromSync(serverCfg) {
  if (window._basicSettingsEditingDirty) return true;
  const pending = _readBasicSettingsPendingDirtyState();
  if (!pending || !pending.ts) return false;
  if (serverCfg && typeof serverCfg === 'object') {
    const serverSig = getBasicSettingsSignature(serverCfg);
    if (serverSig === (pending.sig || getBasicSettingsSignature())) {
      clearBasicSettingsPendingDirty();
      return false;
    }
  }
  if (Date.now() - pending.ts < BASIC_SETTINGS_DIRTY_TTL_MS) return true;
  clearBasicSettingsPendingDirty();
  return false;
}

// [3. 기본 설정] 전역 7개 항목을 safeStorage에 일괄 저장
function _persistBasicSettingsToStorage() {
  safeStorage.setItem('lib_org_name', orgName);
  safeStorage.setItem('lib_cycle_type', cycleType);
  safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
  safeStorage.setItem('lib_auto_holidays', String(autoHolidaysClose));
  safeStorage.setItem('lib_operating_days', JSON.stringify(operatingDays));
  safeStorage.setItem('lib_cycle_base_date', cycleBaseDate);
  safeStorage.setItem('lib_cycle_base_week', String(cycleBaseWeek));
}

// 서버 영구 거부 시 기본 설정을 저장 직전 스냅샷(prevCfg)으로 안전 복원
function _restoreBasicSettingsState(prevCfg, syncFormDom = true) {
  if (!prevCfg || typeof prevCfg !== 'object') return;
  orgName = prevCfg.orgName;
  cycleType = prevCfg.cycleType;
  slotCapacity = prevCfg.slotCapacity;
  autoHolidaysClose = prevCfg.autoHolidaysClose;
  operatingDays = Array.isArray(prevCfg.operatingDays)
    ? prevCfg.operatingDays.slice()
    : ['월', '화', '수', '목', '금'];
  cycleBaseDate = prevCfg.cycleBaseDate;
  cycleBaseWeek = prevCfg.cycleBaseWeek;

  _persistBasicSettingsToStorage();

  const topOrg = document.getElementById('topBarOrgName');
  const covOrg = document.getElementById('coverOrgName');
  if (topOrg) topOrg.textContent = orgName;
  if (covOrg) covOrg.textContent = orgName;

  // 사용자가 저장 대기 중 새 값을 직접 편집하기 시작한 경우 입력 폼 DOM은 건드리지 않음
  if (syncFormDom) {
    const orgInput = document.getElementById('cfgOrgNameInput');
    const cycleSelect = document.getElementById('cfgCycleTypeSelect');
    const capInput = document.getElementById('cfgSlotCapacityInput');
    const holidayCheck = document.getElementById('cfgAutoHolidaysCheck');
    const baseDateInput = document.getElementById('cfgCycleBaseDateInput');
    const baseWeekSelect = document.getElementById('cfgCycleBaseWeekSelect');

    if (orgInput) orgInput.value = orgName;
    if (cycleSelect) cycleSelect.value = cycleType;
    if (capInput) capInput.value = String(slotCapacity);
    if (holidayCheck) holidayCheck.checked = !!autoHolidaysClose;
    if (baseDateInput) baseDateInput.value = cycleBaseDate;
    if (baseWeekSelect) baseWeekSelect.value = String(cycleBaseWeek);

    document.querySelectorAll('.cfg-day-check').forEach(cb => {
      cb.checked = operatingDays.includes(cb.value);
    });
  }
}

// [3. 기본 설정] 입력/체크박스 변경 감지 위임 리스너 (중복 바인딩 방지)
function _isBasicSettingsFormField(el) {
  if (!el) return false;
  if (el.id && _BASIC_SETTINGS_FIELD_IDS.indexOf(el.id) !== -1) return true;
  return !!(el.classList && el.classList.contains('cfg-day-check'));
}

if (!window._basicSettingsDirtyListenerBound) {
  window._basicSettingsDirtyListenerBound = true;
  const _handleBasicSettingFieldChange = (e) => {
    if (e && e.isTrusted && _isBasicSettingsFormField(e.target)) {
      markBasicSettingsDirty();
    }
  };
  document.addEventListener('input', _handleBasicSettingFieldChange);
  document.addEventListener('change', _handleBasicSettingFieldChange);
}

// 운영 설정(B2, B6:B11)만 전송 (B3:B5 관리자 계정·비밀번호는 절대 포함하지 않음)
function postSystemConfigToGas(options = {}) {
  const reqGasUrl = _getActiveAdminGasUrl();
  if (!reqGasUrl) return Promise.resolve({ ok: false, data: null, networkError: false });

  const payload = {
    action: 'saveSystemConfig',
    libraryName: orgName,
    cycleType: cycleType,
    cycleBaseDate: cycleBaseDate,
    cycleBaseWeek: cycleBaseWeek,
    slotCapacity: slotCapacity,
    operatingDays: Array.isArray(operatingDays) ? operatingDays.slice() : [],
    autoHolidaysClose: autoHolidaysClose
  };

  // 인라인 시간대 편집이 열려 있지 않을 때만 시간대 스냅샷을 함께 동기화(선택)
  if (options.includeTimeSlots && activeEditingSlotId === null) {
    const srcSlots = Array.isArray(options.timeSlotsSnapshot) ? options.timeSlotsSnapshot : timeSlots;
    if (Array.isArray(srcSlots) && srcSlots.length > 0) {
      payload.timeSlots = srcSlots
        .filter(s => s && typeof s === 'object')
        .map(s => Object.assign({}, s));
    }
  }

  if (typeof postGasJson === 'function') {
    return postGasJson(payload, { url: reqGasUrl, includeAuth: true, keepalive: true });
  }

  return Promise.resolve({
    ok: false,
    networkError: false,
    data: { status: 'error', code: 'API_NOT_READY', message: '동기화 모듈이 아직 로드되지 않았습니다.' }
  });
}

// 시간대(B12) 단독 저장 (스냅샷·시퀀스·시그니처 일치 검증으로 연속 저장 경합 및 조기 해제 차단)
function saveTimeSlotsOnlyToGas(nextSlots, prevSlots, successMsg) {
  const reqGasUrl = _getActiveAdminGasUrl();
  if (!reqGasUrl) {
    showToast(successMsg);
    return Promise.resolve({ ok: true, localOnly: true });
  }

  const sentSlots = (Array.isArray(nextSlots) ? nextSlots : [])
    .filter(s => s && typeof s === 'object')
    .map(s => Object.assign({}, s));
  const sentSig = getTimeSlotsSignature(sentSlots);
  const saveSeq = (window._timeSlotsSaveSeq = (window._timeSlotsSaveSeq || 0) + 1);

  // api-gas-core.js의 syncTimeSlotsToGas()는 응답 도착 즉시 무조건 clearTimeSlotsDirty()를 호출하므로
  // 연속 저장 경합과 중복 오류 토스트를 막기 위해 postGasJson()으로 직접 전송
  const caller = (typeof postGasJson === 'function')
    ? postGasJson(
      { action: 'saveTimeSlots', timeSlots: sentSlots },
      { url: reqGasUrl, includeAuth: true, keepalive: true }
    )
    : Promise.resolve({
      ok: false,
      networkError: false,
      data: { status: 'error', code: 'API_NOT_READY', message: '동기화 모듈이 아직 로드되지 않았습니다.' }
    });

  return caller.then(res => {
    if (_getActiveAdminGasUrl() !== reqGasUrl) return res;
    // 이미 더 최신 시간대 저장(또는 로그아웃·학교 전환)이 진행됐으면 이전 응답은 무시
    if (saveSeq !== window._timeSlotsSaveSeq) return res;

    if (res && res.ok) {
      if (getTimeSlotsSignature(timeSlots) === sentSig) {
        clearTimeSlotsDirty();
      }
      showToast(successMsg);
      if (typeof fetchGasData === 'function') fetchGasData(true);
      return res;
    }

    // 구버전 Code.gs(v1.19 이하)에서 saveTimeSlots 미지원 시 안내 후 로컬 변경 유지
    if (_isUnknownActionResponse(res)) {
      showToast('⚠️ 연결된 Apps Script가 구버전입니다. [STEP 02]의 v2.0 코드로 재배포해 주세요.');
      return res;
    }

    if (res && res.networkError) {
      showToast('⚠️ 통신 오류로 임시 저장되었습니다. 네트워크 복구 후 다시 저장해 주세요.');
      return res;
    }

    if (res && res.data && res.data.code === 'LOCK_BUSY') {
      showToast('⚠️ 요청이 몰려 임시 저장되었습니다. 잠시 후 다시 저장해 주세요.');
      return res;
    }

    // 영구 거부(AUTH_REQUIRED, INVALID_INPUT, HTTP 오류 등) 시 이전 시간대로 롤백 및 보호 플래그 해제
    if (Array.isArray(prevSlots)) {
      timeSlots = prevSlots.map(s => (s && typeof s === 'object' ? Object.assign({}, s) : s));
      safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
      clearTimeSlotsDirty();
      renderTimeSlotsManager(true);
      if (typeof renderTodaySlots === 'function') renderTodaySlots();
      if (typeof renderCalendar === 'function') renderCalendar();
    } else {
      clearTimeSlotsDirty();
    }

    if (!(res && res.data && res.data.code === 'AUTH_REQUIRED')) {
      showToast(`⚠️ 시간대 시트 반영 실패: ${(res && res.data && res.data.message) || '잠시 후 다시 시도해 주세요.'}`);
    }
    if (typeof fetchGasData === 'function') fetchGasData(true);
    return res;
  }).catch(err => {
    console.error('saveTimeSlotsOnlyToGas error:', err);
    if (_getActiveAdminGasUrl() === reqGasUrl && saveSeq === window._timeSlotsSaveSeq) {
      showToast('⚠️ 시간대 저장 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    }
    return {
      ok: false,
      networkError: true,
      data: { status: 'error', code: 'NETWORK_ERROR', message: '네트워크 연결 상태를 확인해 주세요.' }
    };
  });
}

// -------------------------------------------------------------
// 1. 관리자 서버 토큰 로그인 / 로그아웃 및 계정 관리
// -------------------------------------------------------------
function handleAdminHeaderButtonClick() {
  const headerBtnText = document.getElementById('adminHeaderBtnText');
  if (isAdminLoggedIn) {
    const activeGasUrl = _getActiveAdminGasUrl();

    // 서버 세션 토큰 폐기 및 로컬 세션 정보 정리
    if (typeof adminLogoutViaGas === 'function') {
      adminLogoutViaGas();
    } else if (typeof clearAdminToken === 'function') {
      clearAdminToken();
    }
    if (typeof clearLegacyStoredPassword === 'function') {
      clearLegacyStoredPassword();
    }

    // 로그아웃 직전 발송된 저장 요청의 지연 응답이 상태를 되덮지 못하도록 시퀀스 무효화
    window._basicSettingsSaveSeq = (window._basicSettingsSaveSeq || 0) + 1;
    window._timeSlotsSaveSeq = (window._timeSlotsSaveSeq || 0) + 1;
    window._membersSaveSeq = (window._membersSaveSeq || 0) + 1;
    window._rosterSaveSeq = (window._rosterSaveSeq || 0) + 1;
    isBasicSettingsSaving = false;

    isAdminLoggedIn = false;
    activeEditingSlotId = null;
    // 로그아웃 후 공개 동기화(fetchGasData)가 기본 설정 및 시간대를 정상 수신하도록 양쪽 보호 플래그 모두 해제
    clearBasicSettingsDirty();
    clearTimeSlotsDirty();

    // 공용 PC 개인정보 보호: 시트 연동 상태에서는 로그아웃 시 연락처 명부 캐시 비움
    if (activeGasUrl) {
      membersData = [];
      safeStorage.removeItem('lib_cache_members');
    }

    if (headerBtnText) headerBtnText.textContent = '관리자';
    showToast('관리자 모드에서 로그아웃되었습니다.');

    if (currentActiveTab === 'admin') {
      showTab('today');
    } else if (typeof renderAllViews === 'function') {
      renderAllViews();
    }
    if (activeGasUrl && typeof fetchGasData === 'function') {
      fetchGasData(true);
    }
  } else {
    openModal('adminLoginModal');
  }
}

// 로그인 모달 종료 직후 비동기 history.back() 충돌 및 고아 modal 히스토리 적재 방지
function _switchToAdminTabFromLoginModal() {
  let canReplaceModalHistory = false;
  try {
    canReplaceModalHistory = !!(
      history.state &&
      history.state.appPage === 'modal' &&
      history.state.modalId === 'adminLoginModal'
    );
  } catch (e) {
    canReplaceModalHistory = false;
  }

  if (typeof showTab === 'function') {
    showTab('admin', !canReplaceModalHistory);
  }

  if (canReplaceModalHistory && typeof currentActiveTab !== 'undefined' && currentActiveTab === 'admin') {
    try {
      history.replaceState({ appPage: 'main', tab: 'admin' }, document.title);
    } catch (e) {}
  }
}

async function executeAdminLogin() {
  if (isAdminLoggingIn) return;

  const idInput = document.getElementById('adminLoginIdInput');
  const pwInput = document.getElementById('adminLoginPwInput');
  const headerBtnText = document.getElementById('adminHeaderBtnText');
  const modal = document.getElementById('adminLoginModal');
  const submitBtn = modal ? modal.querySelector('button[onclick*="executeAdminLogin"]') : null;
  const origBtnText = submitBtn ? submitBtn.textContent : '로그인';

  const inputId = idInput ? idInput.value.trim() : '';
  const inputPw = pwInput ? pwInput.value.trim() : '';

  if (!inputId || !inputPw) {
    showToast('아이디와 비밀번호를 모두 입력해 주세요.');
    return;
  }

  const activeGasUrl = _getActiveAdminGasUrl();

  // Case 1: 구글 시트 연동 상태 -> 반드시 서버 토큰 인증 수행 (클라이언트 평문 비교 금지)
  if (activeGasUrl) {
    if (typeof adminLoginViaGas !== 'function') {
      showToast('⚠️ 동기화 모듈이 준비되지 않았습니다. 페이지를 새로고침해 주세요.');
      return;
    }

    isAdminLoggingIn = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = '인증 중...';
    }

    try {
      const res = await adminLoginViaGas(inputId, inputPw);
      if (_getActiveAdminGasUrl() !== activeGasUrl) return;

      if (res && res.ok && res.data && res.data.adminToken) {
        isAdminLoggedIn = true;
        clearBasicSettingsDirty();
        if (pwInput) pwInput.value = '';

        const cfgNameIn = document.getElementById('cfgAdminNameInput');
        const cfgIdIn = document.getElementById('cfgAdminIdInput');
        if (cfgNameIn && typeof adminName !== 'undefined') cfgNameIn.value = adminName;
        if (cfgIdIn && typeof adminId !== 'undefined') cfgIdIn.value = adminId;

        closeModal('adminLoginModal', false);
        if (headerBtnText) headerBtnText.textContent = '로그아웃';

        if (res.data.mustChangeDefaultPassword) {
          showToast('👑 인증 완료! 보안을 위해 [2. 계정 관리]에서 기본 비밀번호(3117)를 변경해 주세요.');
        } else {
          showToast('👑 사서 관리자로 인증되었습니다.');
        }

        _switchToAdminTabFromLoginModal();
        if (typeof renderAllViews === 'function') renderAllViews();
        if (typeof fetchGasData === 'function') fetchGasData(true);
        return;
      }

      if (_isUnknownActionResponse(res)) {
        showToast('⚠️ 구버전 Apps Script가 감지되었습니다. v2.0 Code.gs 재배포가 필요합니다. (콘솔: copyBackendCodeToClipboard())');
        return;
      }

      const errMsg = (res && res.data && res.data.message) || '아이디 또는 비밀번호가 올바르지 않습니다.';
      showToast(`⚠️ ${errMsg}`);
      if (pwInput) {
        pwInput.value = '';
        pwInput.focus();
      }
    } finally {
      isAdminLoggingIn = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = origBtnText;
      }
    }
    return;
  }

  // Case 2: 시트 미연동 초기 설정 상태 -> 기본 계정(admin / 3117)으로 [1. 구글 시트 연동] 진입 허용
  const localId = String(typeof adminId !== 'undefined' && adminId ? adminId : 'admin').trim();
  const localPw = String(typeof adminPw !== 'undefined' && adminPw ? adminPw : '3117').trim();

  if (inputId === localId && inputPw === localPw) {
    isAdminLoggedIn = true;
    if (pwInput) pwInput.value = '';
    closeModal('adminLoginModal', false);
    if (headerBtnText) headerBtnText.textContent = '로그아웃';
    showToast('👑 로컬 관리자 모드로 진입했습니다. [1. 구글 시트 연동]에서 시트를 연결해 주세요.');
    _switchToAdminTabFromLoginModal();
    if (typeof renderAllViews === 'function') renderAllViews();
  } else {
    showToast('⚠️ 아이디 또는 비밀번호가 올바르지 않습니다. (미연동 초기값: admin / 3117)');
    if (pwInput) {
      pwInput.value = '';
      pwInput.focus();
    }
  }
}

async function saveAdminCredentialsFromUI() {
  if (!_ensureAdminAccess() || isAdminAccountSaving) return;

  const nameIn = document.getElementById('cfgAdminNameInput');
  const idIn = document.getElementById('cfgAdminIdInput');
  const pwIn = document.getElementById('cfgAdminPwInput');
  const newName = nameIn ? nameIn.value.trim() : '';
  const newId = idIn ? idIn.value.trim() : '';
  const newPw = pwIn ? pwIn.value.trim() : '';

  if (!newName && !newId && !newPw) {
    showToast('변경할 관리자 정보를 입력해 주세요.');
    return;
  }
  if (newPw && newPw.length < 4) {
    showToast('⚠️ 새 비밀번호는 최소 4자 이상으로 입력해 주세요.');
    if (pwIn) pwIn.focus();
    return;
  }

  const activeGasUrl = _getActiveAdminGasUrl();

  // 미연동 로컬 모드: 비밀번호는 메모리에만 반영하고 localStorage 평문 저장 금지
  if (!activeGasUrl) {
    if (newName) { adminName = newName; safeStorage.setItem('lib_admin_name', adminName); }
    if (newId) { adminId = newId; safeStorage.setItem('lib_admin_id', adminId); }
    if (newPw) { adminPw = newPw; }
    if (typeof clearLegacyStoredPassword === 'function') clearLegacyStoredPassword();
    if (pwIn) pwIn.value = '';
    showToast('💡 로컬 메모리에 반영되었습니다. 영구 저장 및 보안 인증을 위해 구글 시트를 연동해 주세요.');
    return;
  }

  // 연동 모드: 실제로 입력된 계정 필드만 서버에 전송 (B2 도서관명·미입력 비밀번호 미침범)
  const payload = {};
  if (newName) payload.adminName = newName;
  if (newId) payload.adminId = newId;
  if (newPw) payload.adminPassword = newPw;

  isAdminAccountSaving = true;
  showToast('⏳ 관리자 계정 정보를 구글 시트에 저장 중입니다...');

  try {
    const res = (typeof saveAdminAccountViaGas === 'function')
      ? await saveAdminAccountViaGas(payload)
      : await ((typeof postGasJson === 'function')
        ? postGasJson(Object.assign({ action: 'saveAdminAccount' }, payload))
        : Promise.resolve({ ok: false, data: { message: '동기화 모듈을 확인할 수 없습니다.' } }));

    if (_getActiveAdminGasUrl() !== activeGasUrl) return;

    if (res && res.ok) {
      if (typeof clearLegacyStoredPassword === 'function') clearLegacyStoredPassword();
      const updatedName = (res.data && res.data.adminName) || newName || adminName;
      const updatedId = (res.data && res.data.adminId) || newId || adminId;
      adminName = String(updatedName).trim();
      adminId = String(updatedId).trim();
      safeStorage.setItem('lib_admin_name', adminName);
      safeStorage.setItem('lib_admin_id', adminId);

      if (nameIn) nameIn.value = adminName;
      if (idIn) idIn.value = adminId;
      if (pwIn) pwIn.value = '';

      if (res.data && res.data.credentialsChanged) {
        showToast('🔐 계정(아이디/비밀번호)이 변경되어 다른 기기의 기존 세션이 안전하게 만료되었습니다.');
      } else {
        showToast('✓ 관리자 성함 정보가 구글 시트에 안전하게 저장되었습니다.');
      }
      return;
    }

    if (res && res.data && res.data.code === 'AUTH_REQUIRED') return;
    if (_isUnknownActionResponse(res)) {
      showToast('⚠️ 연결된 Apps Script가 구버전입니다. [STEP 02]의 v2.0 코드로 재배포해 주세요.');
      return;
    }
    showToast(`⚠️ 계정 저장 실패: ${(res && res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
  } finally {
    isAdminAccountSaving = false;
  }
}

// -------------------------------------------------------------
// 2. 도서관 설정 아코디언 및 기본 운영 설정
// -------------------------------------------------------------
function toggleAdminSection(secNum) {
  const body = document.getElementById(`accordionBody-${secNum}`);
  const icon = document.getElementById(`accordionIcon-${secNum}`);
  if (!body) return;

  const isClosed = body.classList.contains('hidden');
  if (isClosed) {
    body.classList.remove('hidden');
    if (icon) icon.className = 'fa-solid fa-chevron-up text-slate-400 text-xs transition-transform duration-200';
  } else {
    body.classList.add('hidden');
    if (icon) icon.className = 'fa-solid fa-chevron-down text-slate-400 text-xs transition-transform duration-200';
  }
}

function setCycleCalibrationToCurrentWeek() {
  const input = document.getElementById('cfgCycleBaseDateInput');
  if (input) {
    // 기기 로컬 시간 대신 한국 표준시(KST) 기준일 적용
    input.value = getKoreaTodayStr();
    markBasicSettingsDirty();
    updateCycleCalibrationPreview();
  }
}

function updateCycleCalibrationPreview() {
  const baseDateInput = document.getElementById('cfgCycleBaseDateInput');
  const baseWeekSelect = document.getElementById('cfgCycleBaseWeekSelect');
  const previewEl = document.getElementById('cycleCalibrationPreviewText');
  if (!baseDateInput || !baseWeekSelect || !previewEl) return;

  const dVal = baseDateInput.value || cycleBaseDate;
  const wVal = baseWeekSelect.value || cycleBaseWeek;
  previewEl.innerHTML = `💡 <b>${escapeHtml(dVal)}</b>이 속한 주를 <b>${escapeHtml(wVal)}주차</b>로 설정하여 전역 주차 순환이 정렬됩니다.`;
}

async function saveBasicSettingsFromUI() {
  if (!_ensureAdminAccess() || isBasicSettingsSaving) return;

  const orgInput = document.getElementById('cfgOrgNameInput');
  const cycleSelect = document.getElementById('cfgCycleTypeSelect');
  const capInput = document.getElementById('cfgSlotCapacityInput');
  const holidayCheck = document.getElementById('cfgAutoHolidaysCheck');
  const baseDateInput = document.getElementById('cfgCycleBaseDateInput');
  const baseWeekSelect = document.getElementById('cfgCycleBaseWeekSelect');

  const dayChecks = document.querySelectorAll('.cfg-day-check:checked');
  const nextOpDays = Array.from(dayChecks).map(cb => cb.value);
  if (nextOpDays.length === 0) {
    showToast('⚠️ 최소 1개 이상의 주간 운영 요일을 선택해 주세요.');
    return;
  }

  // 영구 거부(AUTH_REQUIRED·INVALID_INPUT 등) 시 롤백하기 위한 직전 스냅샷 보존
  const prevBasicCfg = {
    orgName,
    cycleType,
    slotCapacity,
    autoHolidaysClose,
    operatingDays: Array.isArray(operatingDays) ? operatingDays.slice() : ['월', '화', '수', '목', '금'],
    cycleBaseDate,
    cycleBaseWeek
  };

  const nextOrgName = (orgInput && orgInput.value.trim()) ? orgInput.value.trim() : orgName;
  const rawCycle = cycleSelect ? String(cycleSelect.value || '').trim() : cycleType;
  const nextCycleType = ['1주', '2주', '1달'].includes(rawCycle) ? rawCycle : cycleType;
  const nextCap = (capInput && capInput.value)
    ? Math.min(20, Math.max(1, parseInt(capInput.value, 10) || 1))
    : slotCapacity;
  const nextAutoHol = holidayCheck ? !!holidayCheck.checked : autoHolidaysClose;
  const rawBaseDate = baseDateInput ? String(baseDateInput.value || '').trim() : cycleBaseDate;
  const nextBaseDate = /^\d{4}-\d{2}-\d{2}$/.test(rawBaseDate) ? rawBaseDate : cycleBaseDate;
  const nextBaseWeek = (baseWeekSelect && baseWeekSelect.value)
    ? Math.min(4, Math.max(1, parseInt(baseWeekSelect.value, 10) || 1))
    : cycleBaseWeek;

  orgName = nextOrgName;
  cycleType = nextCycleType;
  slotCapacity = nextCap;
  autoHolidaysClose = nextAutoHol;
  operatingDays = nextOpDays;
  cycleBaseDate = nextBaseDate;
  cycleBaseWeek = nextBaseWeek;

  _persistBasicSettingsToStorage();
  if (capInput) capInput.value = String(slotCapacity);

  // 로컬 저장 완료 -> 편집 중 플래그 해제 후, 연동 시에는 서버 확정 전 폴링 보호 창(10분) 활성화
  window._basicSettingsEditingDirty = false;
  const includeTimeSlots = (activeEditingSlotId === null && Array.isArray(timeSlots) && timeSlots.length > 0);
  const existingSlotsDirty = readTimeSlotsDirtyState();
  const hadTimeSlotsDirtyBefore = !!(existingSlotsDirty && existingSlotsDirty.ts);
  const timeSlotsSnapshot = includeTimeSlots
    ? timeSlots.filter(s => s && typeof s === 'object').map(s => Object.assign({}, s))
    : null;
  const sentTimeSlotsSig = includeTimeSlots ? getTimeSlotsSignature(timeSlotsSnapshot) : '';

  if (includeTimeSlots) {
    safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  }

  const topOrg = document.getElementById('topBarOrgName');
  const covOrg = document.getElementById('coverOrgName');
  if (topOrg) topOrg.textContent = orgName;
  if (covOrg) covOrg.textContent = orgName;

  updateCycleCalibrationPreview();
  if (typeof renderAllViews === 'function') renderAllViews();

  const editingNotice = (activeEditingSlotId !== null)
    ? ' (편집 중인 시간대 행의 [저장] 버튼도 별도로 눌러 주세요.)'
    : '';

  const activeGasUrl = _getActiveAdminGasUrl();
  if (!activeGasUrl) {
    showToast(`도서관 기본 운영 설정이 저장되었습니다. (정원: ${slotCapacity}명, ${operatingDays.join(',')} 운영)${editingNotice}`);
    return;
  }

  const saveSeq = (window._basicSettingsSaveSeq = (window._basicSettingsSaveSeq || 0) + 1);
  const slotsSaveSeq = includeTimeSlots
    ? (window._timeSlotsSaveSeq = (window._timeSlotsSaveSeq || 0) + 1)
    : 0;

  markBasicSettingsPendingDirty();
  if (includeTimeSlots) markTimeSlotsDirty();

  isBasicSettingsSaving = true;
  try {
    const res = await postSystemConfigToGas({ includeTimeSlots, timeSlotsSnapshot });
    if (_getActiveAdminGasUrl() !== activeGasUrl || saveSeq !== window._basicSettingsSaveSeq) return;

    if (res && res.ok) {
      clearBasicSettingsPendingDirty();
      // 동시 시간대 편집이 없었을 때만 시간대 보호 플래그 해제
      if (
        includeTimeSlots &&
        slotsSaveSeq === window._timeSlotsSaveSeq &&
        getTimeSlotsSignature(timeSlots) === sentTimeSlotsSig
      ) {
        clearTimeSlotsDirty();
      }
      showToast(`✅ 도서관 기본 운영 설정이 구글 시트에 저장되었습니다. (정원: ${slotCapacity}명, ${operatingDays.join(',')} 운영)${editingNotice}`);
      if (typeof fetchGasData === 'function') fetchGasData(true);
      return;
    }

    if (res && res.data && res.data.code === 'AUTH_REQUIRED') {
      // handleAdminAuthExpired()가 이미 세션·탭·모달을 처리했으므로 미반영 로컬 변경만 복구 후 재조회
      clearBasicSettingsPendingDirty();
      _restoreBasicSettingsState(prevBasicCfg, !window._basicSettingsEditingDirty);
      if (
        includeTimeSlots &&
        !hadTimeSlotsDirtyBefore &&
        slotsSaveSeq === window._timeSlotsSaveSeq &&
        getTimeSlotsSignature(timeSlots) === sentTimeSlotsSig
      ) {
        clearTimeSlotsDirty();
      }
      updateCycleCalibrationPreview();
      if (typeof renderAllViews === 'function') renderAllViews();
      if (typeof fetchGasData === 'function') fetchGasData(true);
      return;
    }

    if (_isUnknownActionResponse(res)) {
      showToast('⚠️ 연결된 Apps Script가 구버전입니다. [STEP 02]의 v2.0 코드로 재배포해 주세요.');
      return;
    }

    if (res && res.networkError) {
      showToast(`⚠️ 통신 오류로 기기에 임시 저장되었습니다. 잠시 후 다시 저장해 주세요.${editingNotice}`);
      return;
    }

    if (res && res.data && res.data.code === 'LOCK_BUSY') {
      showToast(`⚠️ 요청이 몰려 기기에 임시 저장되었습니다. 잠시 후 다시 저장해 주세요.${editingNotice}`);
      return;
    }

    // 영구 서버 거부(INVALID_INPUT, SERVER_ERROR, HTTP 오류 등): 대기 플래그 해제 및 이전 설정으로 롤백
    clearBasicSettingsPendingDirty();
    _restoreBasicSettingsState(prevBasicCfg, !window._basicSettingsEditingDirty);
    if (
      includeTimeSlots &&
      !hadTimeSlotsDirtyBefore &&
      slotsSaveSeq === window._timeSlotsSaveSeq &&
      getTimeSlotsSignature(timeSlots) === sentTimeSlotsSig
    ) {
      clearTimeSlotsDirty();
    }
    updateCycleCalibrationPreview();
    if (typeof renderAllViews === 'function') renderAllViews();
    showToast(`⚠️ 설정 시트 반영 실패: ${(res && res.data && res.data.message) || '잠시 후 다시 시도해 주세요.'}`);
    if (typeof fetchGasData === 'function') fetchGasData(true);
  } finally {
    if (saveSeq === window._basicSettingsSaveSeq) {
      isBasicSettingsSaving = false;
    }
  }
}

// -------------------------------------------------------------
// 3. 운영 시간대 빌더 (saveTimeSlots 단독 액션 분리)
// -------------------------------------------------------------
function renderTimeSlotsManager(force = false) {
  const tbody = document.getElementById('cfgTimeSlotsTableBody');
  if (!tbody) return;

  const slots = Array.isArray(timeSlots) ? timeSlots : [];
  if (activeEditingSlotId !== null && !slots.some(s => s && s.id === activeEditingSlotId)) {
    activeEditingSlotId = null;
  }

  // 인라인 편집 중 20초 자동 폴링이 재렌더링하더라도 입력값과 포커스를 유지
  if (!force && activeEditingSlotId !== null) {
    const activeInput = document.getElementById(`editSlotName_${activeEditingSlotId}`);
    if (activeInput && tbody.contains(activeInput)) {
      return;
    }
  }

  tbody.innerHTML = slots.map((slot, idx) => {
    const isEditing = (activeEditingSlotId === slot.id);
    const idHtml = escapeHtml(slot.id);
    const idAttr = _escAdminAttr(slot.id);
    const nameHtml = escapeHtml(slot.name);
    const startHtml = escapeHtml(slot.startTime);
    const endHtml = escapeHtml(slot.endTime);

    if (isEditing) {
      return `
        <tr class="bg-amber-50/70 border-b border-amber-200">
          <td class="p-2.5 text-center font-bold text-amber-700">${idx + 1}</td>
          <td class="p-2.5">
            <input type="text" id="editSlotName_${idHtml}" value="${nameHtml}" class="w-full p-1.5 text-xs border border-amber-300 rounded-lg bg-white font-bold">
          </td>
          <td class="p-2.5 text-center">
            <input type="time" id="editSlotStart_${idHtml}" value="${startHtml}" class="p-1.5 text-xs border border-amber-300 rounded-lg bg-white font-mono font-bold text-center">
          </td>
          <td class="p-2.5 text-center">
            <input type="time" id="editSlotEnd_${idHtml}" value="${endHtml}" class="p-1.5 text-xs border border-amber-300 rounded-lg bg-white font-mono font-bold text-center">
          </td>
          <td class="p-2.5 text-center w-36 min-w-[135px] whitespace-nowrap">
            <div class="inline-flex items-center space-x-1.5 shrink-0">
              <button type="button" onclick="saveEditedTimeSlot('${idAttr}')" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-2xs whitespace-nowrap">저장</button>
              <button type="button" onclick="cancelEditTimeSlot()" class="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg text-xs font-bold whitespace-nowrap">취소</button>
            </div>
          </td>
        </tr>
      `;
    }

    return `
      <tr class="hover:bg-slate-50 transition-colors">
        <td class="p-2.5 text-center font-bold text-slate-400">${idx + 1}</td>
        <td class="p-2.5 font-bold text-slate-800">${nameHtml}</td>
        <td class="p-2.5 text-center font-mono font-semibold text-slate-600">${startHtml}</td>
        <td class="p-2.5 text-center font-mono font-semibold text-slate-600">${endHtml}</td>
        <td class="p-2.5 text-center w-36 min-w-[135px] whitespace-nowrap">
          <div class="inline-flex items-center space-x-2 shrink-0">
            <button type="button" onclick="startEditTimeSlot('${idAttr}')" class="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-xs font-bold transition-colors whitespace-nowrap">
              ✏️ 수정
            </button>
            ${slots.length > 1 ? `
              <button type="button" onclick="deleteTimeSlot('${idAttr}')" class="px-2 py-1 text-rose-500 hover:bg-rose-50 rounded-lg text-xs font-bold transition-colors" title="시간대 삭제">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            ` : '<span class="text-[10px] text-slate-300">최소1개</span>'}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function startEditTimeSlot(slotId) {
  if (!_ensureAdminAccess()) return;
  activeEditingSlotId = slotId;
  renderTimeSlotsManager(true);
}

function cancelEditTimeSlot() {
  activeEditingSlotId = null;
  renderTimeSlotsManager(true);
}

function saveEditedTimeSlot(slotId) {
  if (!_ensureAdminAccess()) return;

  const nameEl = document.getElementById(`editSlotName_${slotId}`);
  const startEl = document.getElementById(`editSlotStart_${slotId}`);
  const endEl = document.getElementById(`editSlotEnd_${slotId}`);

  const newName = nameEl ? nameEl.value.trim() : '';
  const newStart = startEl ? normalizeTimeStr(startEl.value.trim()) : '';
  const newEnd = endEl ? normalizeTimeStr(endEl.value.trim()) : '';

  if (!newName || !newStart || !newEnd) {
    showToast('타임 명칭과 시작/종료 시간을 모두 입력해 주세요.');
    return;
  }
  if (/^\d{2}:\d{2}$/.test(newStart) && /^\d{2}:\d{2}$/.test(newEnd) && newStart >= newEnd) {
    showToast('⚠️ 종료 시간은 시작 시간보다 늦게 설정해 주세요.');
    return;
  }

  const slotList = Array.isArray(timeSlots) ? timeSlots : [];
  const target = slotList.find(s => s && s.id === slotId);
  if (!target) {
    activeEditingSlotId = null;
    renderTimeSlotsManager(true);
    return;
  }

  const prevSlots = JSON.parse(JSON.stringify(slotList));
  target.name = newName;
  target.startTime = newStart;
  target.endTime = newEnd;

  activeEditingSlotId = null;
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  markTimeSlotsDirty();
  renderTimeSlotsManager(true);
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();

  const successMsg = _getActiveAdminGasUrl()
    ? `✓ '${newName}' 시간대가 구글 시트에 저장되었습니다.`
    : `✓ '${newName}' 시간대가 수정되었습니다.`;
  saveTimeSlotsOnlyToGas(timeSlots, prevSlots, successMsg);
}

function showAddTimeSlotRow() {
  if (!_ensureAdminAccess()) return;
  const form = document.getElementById('cfgNewTimeSlotForm');
  if (form) form.classList.remove('hidden');
}

function hideAddTimeSlotRow() {
  const form = document.getElementById('cfgNewTimeSlotForm');
  if (form) form.classList.add('hidden');
}

function confirmAddNewTimeSlot() {
  if (!_ensureAdminAccess()) return;

  const nameInput = document.getElementById('newSlotNameInput');
  const startInput = document.getElementById('newSlotStartInput');
  const endInput = document.getElementById('newSlotEndInput');

  const name = nameInput ? nameInput.value.trim() : '';
  const start = startInput ? normalizeTimeStr(startInput.value.trim()) : '';
  const end = endInput ? normalizeTimeStr(endInput.value.trim()) : '';

  if (!name || !start || !end) {
    showToast('타임 명칭과 시작/종료 시간을 모두 지정해 주세요.');
    return;
  }
  if (/^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && start >= end) {
    showToast('⚠️ 종료 시간은 시작 시간보다 늦게 설정해 주세요.');
    return;
  }

  if (!Array.isArray(timeSlots)) timeSlots = [];
  const prevSlots = JSON.parse(JSON.stringify(timeSlots));
  timeSlots.push({ id: 't_' + Date.now(), name, startTime: start, endTime: end });
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  markTimeSlotsDirty();

  if (nameInput) nameInput.value = '';
  hideAddTimeSlotRow();
  renderTimeSlotsManager(true);
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();

  const successMsg = _getActiveAdminGasUrl()
    ? `✓ '${name}' 시간대가 구글 시트에 추가되었습니다.`
    : `'${name}' 시간대가 추가되었습니다.`;
  saveTimeSlotsOnlyToGas(timeSlots, prevSlots, successMsg);
}

function deleteTimeSlot(slotId) {
  if (!_ensureAdminAccess()) return;

  if (!Array.isArray(timeSlots) || timeSlots.length <= 1) {
    showToast('최소 1개 이상의 봉사 시간대가 유지되어야 합니다.');
    return;
  }

  const prevSlots = JSON.parse(JSON.stringify(timeSlots));
  const nextSlots = timeSlots.filter(s => s && s.id !== slotId);
  if (nextSlots.length === timeSlots.length) return;

  if (activeEditingSlotId === slotId) {
    activeEditingSlotId = null;
  }
  timeSlots = nextSlots;
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  markTimeSlotsDirty();
  renderTimeSlotsManager(true);
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();

  const successMsg = _getActiveAdminGasUrl()
    ? '✓ 시간대가 구글 시트에서 삭제되었습니다.'
    : '시간대가 삭제되었습니다.';
  saveTimeSlotsOnlyToGas(timeSlots, prevSlots, successMsg);
}

// -------------------------------------------------------------
// 4. 봉사위원 명부 관리 모달
// -------------------------------------------------------------
function renderMembersManagerTable() {
  const tbody = document.getElementById('membersManagerTableBody');
  if (!tbody) return;

  const members = Array.isArray(membersData) ? membersData : [];
  if (members.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="p-4 text-center text-slate-400">등록된 봉사위원이 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = members.map((m, idx) => {
    const idArg = (typeof m.id === 'number' && Number.isFinite(m.id))
      ? String(m.id)
      : `'${_escAdminAttr(m.id)}'`;
    return `
      <tr class="hover:bg-slate-50">
        <td class="p-2.5 text-center text-slate-400 font-mono">${idx + 1}</td>
        <td class="p-2.5 font-bold text-slate-800">${escapeHtml(m.name)}</td>
        <td class="p-2.5 font-mono text-slate-600">${escapeHtml(m.phone || '-')}</td>
        <td class="p-2.5 text-center">
          <button type="button" onclick="deleteMember(${idArg})" class="text-rose-500 hover:text-rose-700 font-bold" title="삭제">
            <i class="fa-solid fa-trash-can"></i>
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function _refreshAfterMembersChange() {
  renderMembersManagerTable();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
}

function addNewMemberFromModal() {
  if (!_ensureAdminAccess()) return;

  const nameInput = document.getElementById('newMemberNameInput');
  const phoneInput = document.getElementById('newMemberPhoneInput');
  const name = nameInput ? nameInput.value.trim() : '';
  const phone = phoneInput ? phoneInput.value.trim() : '';

  if (!name) {
    showToast('봉사위원 성함을 입력해 주세요.');
    return;
  }

  if (!Array.isArray(membersData)) membersData = [];
  const prevMembers = membersData.map(m => Object.assign({}, m));
  const newId = membersData.length > 0
    ? Math.max(0, ...membersData.map(m => Number(m.id) || 0)) + 1
    : 1;
  membersData.push({ id: newId, name, phone });
  safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));

  if (nameInput) nameInput.value = '';
  if (phoneInput) phoneInput.value = '';
  _refreshAfterMembersChange();

  const reqGasUrl = _getActiveAdminGasUrl();
  if (!reqGasUrl || typeof syncMembersToGas !== 'function') {
    showToast(`✓ [${name}] 위원이 등록되었습니다.`);
    return;
  }

  const saveSeq = (window._membersSaveSeq = (window._membersSaveSeq || 0) + 1);
  syncMembersToGas(membersData).then(res => {
    if (_getActiveAdminGasUrl() !== reqGasUrl) return;
    if (res && res.ok) {
      showToast(`✓ [${name}] 위원이 구글 시트에 등록되었습니다.`);
      if (typeof fetchGasData === 'function') fetchGasData(true);
    } else if (_isPermanentAdminRejection(res) && saveSeq === window._membersSaveSeq) {
      membersData = prevMembers;
      safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
      _refreshAfterMembersChange();
    }
  });
}

function deleteMember(memberId) {
  if (!_ensureAdminAccess()) return;

  const members = Array.isArray(membersData) ? membersData : [];
  const prevMembers = members.map(m => Object.assign({}, m));
  const target = members.find(m => String(m.id) === String(memberId));
  const name = target ? target.name : '';
  membersData = members.filter(m => String(m.id) !== String(memberId));
  safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
  _refreshAfterMembersChange();

  const reqGasUrl = _getActiveAdminGasUrl();
  if (!reqGasUrl || typeof syncMembersToGas !== 'function') {
    showToast(`[${name}] 위원이 명부에서 삭제되었습니다.`);
    return;
  }

  const saveSeq = (window._membersSaveSeq = (window._membersSaveSeq || 0) + 1);
  syncMembersToGas(membersData).then(res => {
    if (_getActiveAdminGasUrl() !== reqGasUrl) return;
    if (res && res.ok) {
      showToast(`✓ [${name}] 위원이 구글 시트 명부에서 삭제되었습니다.`);
      if (typeof fetchGasData === 'function') fetchGasData(true);
    } else if (_isPermanentAdminRejection(res) && saveSeq === window._membersSaveSeq) {
      membersData = prevMembers;
      safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
      _refreshAfterMembersChange();
    }
  });
}

// -------------------------------------------------------------
// 5. 봉사 일정 배정 모달 및 순번 업데이트
// -------------------------------------------------------------
function getScheduleMemberSelectOptions(selectedName) {
  const members = Array.isArray(membersData) ? membersData : [];
  let opts = `<option value="공석" ${(!selectedName || selectedName === '공석') ? 'selected' : ''}>공석</option>`;
  members.forEach(m => {
    const mName = String(m.name || '');
    const isSel = (mName === selectedName);
    const safeName = escapeHtml(mName);
    opts += `<option value="${safeName}" ${isSel ? 'selected' : ''}>${safeName}</option>`;
  });
  return opts;
}

function _refreshAfterRosterChange() {
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof renderMyTab === 'function') renderMyTab();
  renderScheduleAssignTable();
}

function updateScheduleAssignment(weekNum, dayName, timeStr, roleIdx, selectedVal) {
  if (!_ensureAdminAccess()) return;

  const wNum = Number(weekNum) || 1;
  const rIdx = Math.max(1, parseInt(roleIdx, 10) || 1);
  const cleanVal = (selectedVal === '공석') ? '' : String(selectedVal || '').trim();
  const sNorm = normalizeTimeStr(timeStr);
  const dayShort = String(dayName || '').slice(0, 1);

  if (!Array.isArray(rosterData)) rosterData = [];
  const prevRoster = rosterData.map(r => (r && typeof r === 'object' ? Object.assign({}, r) : r));

  let rMatch = rosterData.find(
    r => r && Number(r.week) === wNum && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm
  );
  if (rMatch) {
    rMatch[`name${rIdx}`] = cleanVal;
    if (rIdx === 1) rMatch.name1 = cleanVal;
    if (rIdx === 2) rMatch.name2 = cleanVal;
  } else {
    const newId = rosterData.length > 0
      ? Math.max(0, ...rosterData.map(r => Number(r && r.id) || 0)) + 1
      : 1;
    rMatch = {
      id: newId,
      week: wNum,
      day: dayName,
      time: sNorm
    };
    rMatch[`name${rIdx}`] = cleanVal;
    if (rIdx === 1) rMatch.name1 = cleanVal;
    if (rIdx === 2) rMatch.name2 = cleanVal;
    rosterData.push(rMatch);
  }

  safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
  _refreshAfterRosterChange();

  const label = `${wNum}주차 ${dayName} ${sNorm} 봉사위원 ${rIdx}`;
  const reqGasUrl = _getActiveAdminGasUrl();
  if (!reqGasUrl || typeof syncRosterToGas !== 'function') {
    showToast(`✓ ${label}이(가) ${cleanVal || '공석'}(으)로 저장되었습니다.`);
    return;
  }

  const saveSeq = (window._rosterSaveSeq = (window._rosterSaveSeq || 0) + 1);
  syncRosterToGas(rosterData).then(res => {
    if (_getActiveAdminGasUrl() !== reqGasUrl) return;
    if (res && res.ok) {
      showToast(`✓ ${label}이(가) ${cleanVal || '공석'}(으)로 시트에 반영되었습니다.`);
    } else if (_isPermanentAdminRejection(res) && saveSeq === window._rosterSaveSeq) {
      rosterData = prevRoster;
      safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
      _refreshAfterRosterChange();
    }
  });
}

function openScheduleAssignmentModal() {
  if (!_ensureAdminAccess()) return;
  scheduleAssignActiveWeek = 1;
  renderScheduleAssignWeekTabs();
  renderScheduleAssignTable();
  openModal('scheduleAssignmentModal');
}

function renderScheduleAssignWeekTabs() {
  const tabsContainer = document.getElementById('scheduleAssignWeekTabs');
  const infoEl = document.getElementById('scheduleAssignCycleInfo');
  if (!tabsContainer) return;

  const weekLimit = (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
  if (scheduleAssignActiveWeek > weekLimit) scheduleAssignActiveWeek = 1;
  if (infoEl) infoEl.textContent = `운영 주기: ${cycleType} (${weekLimit}개 팀 순환)`;

  let tabsHtml = '';
  for (let w = 1; w <= weekLimit; w++) {
    const isActive = (w === scheduleAssignActiveWeek);
    const btnClass = isActive
      ? 'px-3 py-1.5 text-xs font-extrabold rounded-lg bg-indigo-600 text-white shadow-xs'
      : 'px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors';
    tabsHtml += `<button type="button" onclick="setScheduleAssignWeek(${w})" class="${btnClass}">${w}주차 팀</button>`;
  }
  tabsContainer.innerHTML = tabsHtml;
}

function setScheduleAssignWeek(w) {
  scheduleAssignActiveWeek = w;
  renderScheduleAssignWeekTabs();
  renderScheduleAssignTable();
}

function renderScheduleAssignTable() {
  const tbody = document.getElementById('scheduleAssignTableBody');
  if (!tbody) return;

  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const weekLimit = (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
  if (scheduleAssignActiveWeek > weekLimit) scheduleAssignActiveWeek = 1;
  const thead = tbody.closest('table')?.querySelector('thead tr');

  if (thead) {
    let thHtml = `
      <th class="p-2.5 text-center w-20">요일</th>
      <th class="p-2.5 w-32">시간대</th>
    `;
    for (let r = 1; r <= cap; r++) {
      const roleLabel = (r === 1) ? '봉사위원 1' : (r === 2 ? '봉사위원 2' : `봉사위원 ${r}`);
      thHtml += `<th class="p-2.5">${roleLabel}</th>`;
    }
    thead.innerHTML = thHtml;
  }

  const opDays = (Array.isArray(operatingDays) && operatingDays.length > 0) ? operatingDays : ['월', '화', '수', '목', '금'];
  const dayFullNameMap = { '월': '월요일', '화': '화요일', '수': '수요일', '목': '목요일', '금': '금요일', '토': '토요일', '일': '일요일' };
  const days = opDays.map(d => dayFullNameMap[d] || `${d}요일`);
  const slots = Array.isArray(timeSlots) ? timeSlots : [];
  const rosters = Array.isArray(rosterData) ? rosterData : [];

  let rowsHtml = '';
  days.forEach(day => {
    const dayAttr = _escAdminAttr(day);
    const dayHtml = escapeHtml(day);
    slots.forEach((slot, sIdx) => {
      const sNorm = normalizeTimeStr(slot.startTime);
      const startAttr = _escAdminAttr(slot.startTime);
      const rMatch = rosters.find(
        r => r && Number(r.week) === Number(scheduleAssignActiveWeek) && String(r.day || '').startsWith(day.slice(0, 1)) && normalizeTimeStr(r.time) === sNorm
      );

      let dropCols = '';
      for (let r = 1; r <= cap; r++) {
        const currentWorker = (rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '') || '';
        const opts = getScheduleMemberSelectOptions(currentWorker);
        dropCols += `
          <td class="p-2">
            <select onchange="updateScheduleAssignment(${Number(scheduleAssignActiveWeek) || 1}, '${dayAttr}', '${startAttr}', ${r}, this.value)" class="w-full p-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-800 font-semibold focus:ring-2 focus:ring-indigo-500/20 focus:outline-none">
              ${opts}
            </select>
          </td>
        `;
      }

      rowsHtml += `
        <tr class="hover:bg-slate-50 transition-colors">
          ${sIdx === 0 ? `<td rowspan="${slots.length}" class="p-2.5 text-center font-bold text-slate-700 bg-slate-50/50 border-r border-slate-100 align-middle">${dayHtml}</td>` : ''}
          <td class="p-2.5 font-medium text-slate-600">${escapeHtml(slot.name)} (${escapeHtml(slot.startTime)})</td>
          ${dropCols}
        </tr>
      `;
    });
  });

  tbody.innerHTML = rowsHtml;
}

// -------------------------------------------------------------
// 6. 신학기 시트 데이터 초기화 모달 (서버 확정 후 로컬 정리)
// -------------------------------------------------------------
function openResetModal() {
  if (!_ensureAdminAccess()) return;
  const inEl = document.getElementById('resetConfirmInput');
  if (inEl) inEl.value = '';
  openModal('resetModal');
}

async function executeResetConfirmed() {
  if (!_ensureAdminAccess() || isResettingSemester) return;

  const inEl = document.getElementById('resetConfirmInput');
  if (!inEl || inEl.value.trim() !== '초기화') {
    showToast('정확히 "초기화"라고 타이핑해 주세요.');
    return;
  }

  const activeGasUrl = _getActiveAdminGasUrl();
  isResettingSemester = true;

  try {
    // 연동 상태에서는 반드시 서버 clearContent 성공을 확인한 뒤 로컬 데이터를 비움
    if (activeGasUrl) {
      showToast('⏳ 구글 시트 데이터를 초기화하는 중입니다...');
      const res = (typeof postGasJson === 'function')
        ? await postGasJson({ action: 'resetNewSemester', slotCapacity: slotCapacity })
        : { ok: false, data: { message: '동기화 모듈이 아직 로드되지 않았습니다.' } };

      if (_getActiveAdminGasUrl() !== activeGasUrl) return;
      if (!res || !res.ok) {
        if (res && res.data && res.data.code === 'AUTH_REQUIRED') return;
        showToast(`⚠️ 시트 초기화 실패: ${(res && res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
        return;
      }
    }

    membersData = [];
    rosterData = [];
    overrideLog = {};
    attendanceLog = {};

    safeStorage.setItem('lib_cache_members', JSON.stringify([]));
    safeStorage.setItem('lib_cache_roster', JSON.stringify([]));
    safeStorage.setItem('lib_cache_overrides', JSON.stringify({}));
    safeStorage.setItem('lib_cache_attendance', JSON.stringify({}));

    // 대기 큐 및 메모리 가드를 모두 비워 초기화 직후 이전 데이터가 부활하지 않도록 차단
    if (typeof clearPendingSyncQueues === 'function') {
      clearPendingSyncQueues();
    } else {
      safeStorage.removeItem('lib_pending_overrides');
      safeStorage.removeItem('lib_pending_attendance');
      window._sosMemoryGuard = {};
      window._sosCacheMemory = {};
      window._knownSubstitutes = {};
      window._latestServerOverrides = null;
      window._sosBootSyncedOnce = false;
    }
    window._pendingOverridesInFlight = {};
    window._pendingAttendanceInFlight = {};

    closeModal('resetModal');
    if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
    if (typeof renderAllViews === 'function') renderAllViews();
    showToast('🌸 신학기 리셋 완료: 모든 명부와 순번, 활동 데이터가 초기화되었습니다.');

    if (activeGasUrl && typeof fetchGasData === 'function') {
      fetchGasData(true);
    }
  } finally {
    isResettingSemester = false;
  }
}
