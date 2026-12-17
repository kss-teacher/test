// =============================================================
// [메인 애플리케이션 엔트리 v2.0: 보안 세션 복원, 캐시 로드, 탭 전환, 뷰 갱신, 초기화]
// 의존성: config-holidays, state-utils, pwa-env, api-gas, excel-io, share-print,
//         sos-engine, views-today, views-attendance, views-calendar,
//         views-roster-profile, views-admin
// =============================================================

// 허용된 메인 탭 ID 목록
const VALID_MAIN_TABS = ['today', 'calendar', 'roster', 'my', 'admin'];

// -------------------------------------------------------------
// 0. 내부 유틸리티 (JSON 안전 파싱, URL 키 정규화, 레거시 비밀번호 정리, 폼 동기화)
// -------------------------------------------------------------

// localStorage JSON 안전 파싱 (손상된 문자열로 인한 부팅 중단 방지)
function _safeParseStoredJson(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

// 비교용 GAS URL 정규화 (pwa-env.js 헬퍼 우선 사용)
function _normalizeBootGasUrlKey(url) {
  if (typeof normalizeGasUrlKey === 'function') {
    return normalizeGasUrlKey(url);
  }
  return String(url || '').trim().replace(/\/+$/, '');
}

// 과거 버전에 localStorage로 저장되던 평문 관리자 비밀번호 흔적 제거
function _cleanupLegacyAdminPassword() {
  if (typeof clearLegacyStoredPassword === 'function') {
    clearLegacyStoredPassword();
    return;
  }
  try {
    safeStorage.removeItem('lib_admin_pw');
  } catch (e) {}
}

// [3. 기본 설정] 입력 필드·체크박스를 현재 전역 상태와 동기화
// - respectActiveElement: true면 현재 포커스 중인 입력 칸 덮어쓰기 방지
function _syncBasicSettingsFormFromState(respectActiveElement = true) {
  const activeEl = respectActiveElement ? document.activeElement : null;

  const orgIn = document.getElementById('cfgOrgNameInput');
  if (orgIn && activeEl !== orgIn) orgIn.value = orgName;

  const cycIn = document.getElementById('cfgCycleTypeSelect');
  if (cycIn && activeEl !== cycIn) cycIn.value = cycleType;

  const capInput = document.getElementById('cfgSlotCapacityInput');
  if (capInput && activeEl !== capInput) capInput.value = String(slotCapacity);

  const cDateIn = document.getElementById('cfgCycleBaseDateInput');
  if (cDateIn && activeEl !== cDateIn) cDateIn.value = cycleBaseDate;

  const cWeekIn = document.getElementById('cfgCycleBaseWeekSelect');
  if (cWeekIn && activeEl !== cWeekIn) cWeekIn.value = String(cycleBaseWeek);

  const holidayCheck = document.getElementById('cfgAutoHolidaysCheck');
  if (holidayCheck) holidayCheck.checked = !!autoHolidaysClose;

  const opDays = Array.isArray(operatingDays) ? operatingDays : [];
  document.querySelectorAll('.cfg-day-check').forEach(cb => {
    cb.checked = opDays.includes(cb.value);
  });
}

// 현재 탭에서 유효한 관리자 세션 토큰을 보유 중인지 확인
function _hasActiveServerAdminToken() {
  return (typeof hasValidAdminToken === 'function') && hasValidAdminToken();
}

// 부팅 시 관리자 서버 세션 상태 복원 (토큰 유효성은 이어지는 fetchGasData(false)의 getAdminData에서 서버 검증)
function restoreAdminSessionOnBoot() {
  const headerBtnText = document.getElementById('adminHeaderBtnText');
  const activeGasUrl = String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
  const hasToken = _hasActiveServerAdminToken();

  if (activeGasUrl && hasToken) {
    isAdminLoggedIn = true;
    if (headerBtnText) headerBtnText.textContent = '로그아웃';
    return true;
  }

  // 시트 미연동 상태에 잔류한 이전 세션 토큰이 있다면 즉시 제거
  if (!activeGasUrl && hasToken && typeof clearAdminToken === 'function') {
    clearAdminToken();
  }
  isAdminLoggedIn = false;
  if (headerBtnText) headerBtnText.textContent = '관리자';
  return false;
}

// -------------------------------------------------------------
// 1. 메인 탭 전환 제어
// -------------------------------------------------------------
function showTab(tabId, pushHistory = true) {
  try {
    const targetTab = VALID_MAIN_TABS.includes(tabId) ? tabId : 'today';

    // 관리자 탭 진입 가드 (시트 연동 상태에서는 유효한 서버 세션 토큰 보유 여부까지 확인)
    if (targetTab === 'admin') {
      const activeGasUrl = String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
      const missingServerToken = !!(activeGasUrl && !_hasActiveServerAdminToken());

      if (!isAdminLoggedIn || missingServerToken) {
        if (missingServerToken && isAdminLoggedIn) {
          isAdminLoggedIn = false;
          const headerBtnText = document.getElementById('adminHeaderBtnText');
          if (headerBtnText) headerBtnText.textContent = '관리자';
        }
        if (typeof openModal === 'function') openModal('adminLoginModal');
        return;
      }
    }

    currentActiveTab = targetTab;

    VALID_MAIN_TABS.forEach(t => {
      const sec = document.getElementById(`tabContent-${t}`);
      const nav = document.getElementById(`navTab-${t}`);
      const mNav = document.getElementById(`mNavTab-${t}`);

      if (sec) {
        if (t === targetTab) sec.classList.remove('hidden');
        else sec.classList.add('hidden');
      }

      if (nav) {
        // 데스크톱 상단 탭 줄바꿈 방지 및 도서관 설정 아이콘·텍스트 수평 정렬 유지
        const adminFlex = (t === 'admin') ? ' flex items-center space-x-1' : '';
        nav.className = (t === targetTab)
          ? `px-3.5 py-2 rounded-lg transition-all bg-white text-slate-900 shadow-2xs whitespace-nowrap${adminFlex}`
          : `px-3.5 py-2 rounded-lg transition-all hover:text-slate-900 whitespace-nowrap${adminFlex}`;
      }

      if (mNav) {
        mNav.className = (t === targetTab)
          ? 'flex flex-col items-center space-y-0.5 text-amber-600 whitespace-nowrap'
          : 'flex flex-col items-center space-y-0.5 text-slate-500 whitespace-nowrap';
      }
    });

    if (targetTab === 'today' && typeof renderTodaySlots === 'function') {
      renderTodaySlots();
    } else if (targetTab === 'calendar' && typeof renderCalendar === 'function') {
      renderCalendar();
    } else if (targetTab === 'roster' && typeof renderRosterTable === 'function') {
      renderRosterTable();
    } else if (targetTab === 'my' && typeof renderMyTab === 'function') {
      renderMyTab();
    } else if (targetTab === 'admin') {
      if (typeof renderTimeSlotsManager === 'function') renderTimeSlotsManager();
      if (typeof renderMembersManagerTable === 'function') renderMembersManagerTable();
      if (typeof updateConnectedSheetUI === 'function') updateConnectedSheetUI();
    }

    if (pushHistory) {
      try {
        history.pushState({ appPage: 'main', tab: targetTab }, document.title);
      } catch (e) {}
    }
  } catch (err) {
    console.error('showTab error:', err);
  }
}

// -------------------------------------------------------------
// 2. 전체 뷰 및 설정 폼 일괄 갱신 ([3. 기본 설정] dirty 보호 연동)
// -------------------------------------------------------------
function renderAllViews() {
  try {
    if (typeof renderTodaySlots === 'function') renderTodaySlots();
    if (typeof renderCalendar === 'function') renderCalendar();
    if (typeof renderRosterTable === 'function') renderRosterTable();
    if (typeof renderMyTab === 'function') renderMyTab();
    if (typeof renderTimeSlotsManager === 'function') renderTimeSlotsManager();
    if (typeof renderMembersManagerTable === 'function') renderMembersManagerTable();

    const topName = document.getElementById('topBarOrgName');
    if (topName) topName.textContent = orgName;
    const covName = document.getElementById('coverOrgName');
    if (covName) covName.textContent = orgName;

    // [3. 기본 설정] 편집 중이거나 저장 확정 대기(10분 보호 창) 중에는 폼·체크박스 덮어쓰기 차단
    const basicSettingsProtected = (typeof isBasicSettingsDirty === 'function') && isBasicSettingsDirty();
    if (!basicSettingsProtected) {
      _syncBasicSettingsFormFromState(true);
    }

    if (typeof updateConnectedSheetUI === 'function') updateConnectedSheetUI();
    if (typeof updateCycleCalibrationPreview === 'function') updateCycleCalibrationPreview();
  } catch (err) {
    console.error('renderAllViews error:', err);
  }
}

// -------------------------------------------------------------
// 3. 로컬스토리지 캐시 및 설정 복원 (lib_admin_pw 완전 제거, 개인정보 캐시 가드)
// -------------------------------------------------------------
function loadStoredCache() {
  try {
    // v2.0 보안 정책: 과거 로컬스토리지에 저장됐던 평문 비밀번호를 즉시 폐기
    _cleanupLegacyAdminPassword();
    // 미연동 초기 설정 진입용 기본 비밀번호는 메모리에만 유지 (스토리지 미저장)
    adminPw = 'admin1234';

    orgName = String(safeStorage.getItem('lib_org_name') || orgName).trim() || '꿈빛도서관';
    adminName = String(safeStorage.getItem('lib_admin_name') || adminName).trim() || '사서교사';
    adminId = String(safeStorage.getItem('lib_admin_id') || adminId).trim() || 'admin';

    const storedCycle = String(safeStorage.getItem('lib_cycle_type') || cycleType).trim();
    cycleType = ['1주', '2주', '1달'].includes(storedCycle) ? storedCycle : cycleType;

    gasApiUrl = String(safeStorage.getItem('lib_gas_url') || '').trim();
    if (gasApiUrl && typeof isValidGasUrl === 'function' && !isValidGasUrl(gasApiUrl)) {
      gasApiUrl = '';
      safeStorage.removeItem('lib_gas_url');
    }
    // 구버전 캐시에서 업그레이드된 경우 학교 전환 비교 기준 키(lib_last_gas_url) 보정
    if (gasApiUrl && !safeStorage.getItem('lib_last_gas_url')) {
      safeStorage.setItem('lib_last_gas_url', gasApiUrl);
    }

    const rawSheetUrl = String(safeStorage.getItem('lib_connected_sheet_url') || '').trim();
    connectedSheetUrl = /^https:\/\//i.test(rawSheetUrl) ? rawSheetUrl : '';

    const rawSheetId = String(safeStorage.getItem('lib_connected_sheet_id') || '').trim();
    connectedSheetId = /^[a-zA-Z0-9-_]+$/.test(rawSheetId) ? rawSheetId : '';

    const sCap = safeStorage.getItem('lib_slot_capacity');
    if (sCap) {
      slotCapacity = Math.min(20, Math.max(1, parseInt(sCap, 10) || slotCapacity));
    }

    const sDays = _safeParseStoredJson(safeStorage.getItem('lib_operating_days'));
    if (Array.isArray(sDays) && sDays.length > 0) {
      operatingDays = sDays.map(d => String(d || '').trim()).filter(Boolean);
    }

    const sAutoHol = safeStorage.getItem('lib_auto_holidays');
    if (sAutoHol !== null) {
      autoHolidaysClose = (sAutoHol === 'true');
    }

    const sBaseDate = String(safeStorage.getItem('lib_cycle_base_date') || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(sBaseDate)) {
      cycleBaseDate = sBaseDate;
    }

    const sBaseW = safeStorage.getItem('lib_cycle_base_week');
    if (sBaseW) {
      cycleBaseWeek = Math.min(4, Math.max(1, parseInt(sBaseW, 10) || 1));
    }

    const sSlots = _safeParseStoredJson(safeStorage.getItem('lib_time_slots'));
    if (Array.isArray(sSlots) && sSlots.length > 0) {
      const normalizedSlots = sSlots
        .filter(s => s && typeof s === 'object' && (s.name || s.startTime))
        .map((s, idx) => ({
          id: s.id || `t_${idx + 1}`,
          name: String(s.name || `시간대 ${idx + 1}`).trim(),
          startTime: (typeof normalizeTimeStr === 'function')
            ? normalizeTimeStr(s.startTime || '')
            : String(s.startTime || '').trim(),
          endTime: (typeof normalizeTimeStr === 'function')
            ? normalizeTimeStr(s.endTime || '')
            : String(s.endTime || '').trim()
        }))
        .filter(s => s.startTime);
      if (normalizedSlots.length > 0) timeSlots = normalizedSlots;
    }

    // 공용 PC 개인정보 보호: 시트 연동 상태에서 유효 관리자 토큰이 없으면 연락처 명부 캐시 미복원 및 정리
    const canLoadMemberCache = !gasApiUrl || _hasActiveServerAdminToken();
    if (canLoadMemberCache) {
      const sMem = _safeParseStoredJson(safeStorage.getItem('lib_cache_members'));
      if (Array.isArray(sMem)) {
        membersData = sMem.filter(m => m && typeof m === 'object' && m.name);
      }
    } else {
      membersData = [];
      safeStorage.removeItem('lib_cache_members');
    }

    const sRos = _safeParseStoredJson(safeStorage.getItem('lib_cache_roster'));
    if (Array.isArray(sRos)) {
      rosterData = sRos
        .filter(r => r && typeof r === 'object')
        .map(r => Object.assign({}, r, {
          time: (typeof normalizeTimeStr === 'function') ? normalizeTimeStr(r.time) : String(r.time || '').trim()
        }));
    }

    const sOver = _safeParseStoredJson(safeStorage.getItem('lib_cache_overrides'));
    if (sOver && typeof sOver === 'object' && !Array.isArray(sOver)) {
      overrideLog = sOver;
    }

    const sAtt = _safeParseStoredJson(safeStorage.getItem('lib_cache_attendance'));
    if (sAtt && typeof sAtt === 'object' && !Array.isArray(sAtt)) {
      attendanceLog = sAtt;
    }

    const savedMyName = String(safeStorage.getItem('lib_my_name') || '').trim();
    if (savedMyName) {
      myVolunteerName = savedMyName;
    }

    // 초기 상단·표지·연동/계정·기본 설정 폼 DOM 채움 (dirty 보호 창이 활성화된 새로고침에도 최신값 반영)
    const topName = document.getElementById('topBarOrgName');
    if (topName) topName.textContent = orgName;
    const covName = document.getElementById('coverOrgName');
    if (covName) covName.textContent = orgName;

    const gasIn = document.getElementById('cfgGasUrlInput');
    if (gasIn) gasIn.value = gasApiUrl;

    const admNameIn = document.getElementById('cfgAdminNameInput');
    if (admNameIn) admNameIn.value = adminName;
    const admIdIn = document.getElementById('cfgAdminIdInput');
    if (admIdIn) admIdIn.value = adminId;
    const admPwIn = document.getElementById('cfgAdminPwInput');
    if (admPwIn) admPwIn.value = '';

    _syncBasicSettingsFormFromState(false);
  } catch (err) {
    console.error('loadStoredCache error:', err);
  }
}

// -------------------------------------------------------------
// 4. 시스템 기동 초기화 (순차적 무결성 체결)
// -------------------------------------------------------------
window.addEventListener('DOMContentLoaded', function () {
  try {
    // 기기 로컬 시간 대신 한국 표준시(KST)로 당일 날짜 및 캘린더 연·월 동기화
    const todayKst = (typeof getKoreaTodayStr === 'function')
      ? getKoreaTodayStr()
      : formatDate(new Date());
    currentDateStr = todayKst;
    const kstParts = todayKst.split('-');
    if (kstParts.length === 3) {
      calendarYear = parseInt(kstParts[0], 10) || calendarYear;
      calendarMonth = parseInt(kstParts[1], 10) || calendarMonth;
    }

    // 1) 로컬 캐시 복원 (lib_admin_pw 제거 및 비인증 명부 캐시 보호 포함)
    loadStoredCache();

    // 2) URL 파라미터(?lib=...) 학교 연동 확인 및 학교 전환 시 이전 토큰·dirty 플래그 완전 정리
    const prevRawGasUrl = String(gasApiUrl || safeStorage.getItem('lib_last_gas_url') || '').trim();
    const prevGasUrlKey = _normalizeBootGasUrlKey(prevRawGasUrl);
    const wasDisconnectedBeforeBoot = !String(gasApiUrl || '').trim();

    if (typeof initUrlParameters === 'function') {
      initUrlParameters();
    }

    const nextGasUrlKey = _normalizeBootGasUrlKey(gasApiUrl);
    const switchedSchoolOnBoot = !!(prevGasUrlKey && nextGasUrlKey && prevGasUrlKey !== nextGasUrlKey);
    const newlyConnectedOnBoot = !!(wasDisconnectedBeforeBoot && nextGasUrlKey);

    if (switchedSchoolOnBoot || newlyConnectedOnBoot) {
      const staleToken = (typeof getAdminToken === 'function') ? getAdminToken() : '';
      if (switchedSchoolOnBoot && staleToken && typeof adminLogoutViaGas === 'function') {
        adminLogoutViaGas(prevRawGasUrl, staleToken);
      }
      if (typeof clearAdminToken === 'function') clearAdminToken();
      if (typeof clearTimeSlotsDirty === 'function') clearTimeSlotsDirty();
      if (typeof clearBasicSettingsDirty === 'function') clearBasicSettingsDirty();
      isAdminLoggedIn = false;
      membersData = [];
      safeStorage.removeItem('lib_cache_members');
    }

    // 3) 관리자 서버 세션 토큰 복원 (bootSosSyncGuard가 정확한 권한으로 재전송하도록 선행 실행)
    const isAdminRestored = restoreAdminSessionOnBoot();

    // 4) SOS 보호 큐 복원 -> 내비게이션/드래그&드롭/PWA -> 미리보기 -> 전체 뷰 렌더링
    if (typeof bootSosSyncGuard === 'function') bootSosSyncGuard();
    if (typeof initNavigationHistory === 'function') initNavigationHistory();
    const savedHistoryTab = (history.state && history.state.tab) ? String(history.state.tab) : '';

    if (typeof initExcelDragAndDrop === 'function') initExcelDragAndDrop();
    if (typeof initPwaInstallEngine === 'function') initPwaInstallEngine();
    if (typeof updateCycleCalibrationPreview === 'function') updateCycleCalibrationPreview();
    renderAllViews();

    // 5) 동일 탭에서 유효한 관리자 세션 복원 시 웰컴 게이트 생략 및 직전 탭 복구
    if (isAdminRestored) {
      if (typeof updateUserBadgeUI === 'function') updateUserBadgeUI();
      if (savedHistoryTab && savedHistoryTab !== 'today' && VALID_MAIN_TABS.includes(savedHistoryTab)) {
        showTab(savedHistoryTab, false);
      }
    } else if (typeof initGateModal === 'function') {
      initGateModal(false);
    }

    // 6) 구글 시트 연동 상태면 초기 동기화 실행 (토큰 보유 시 getAdminData로 서버 세션 즉시 검증)
    if (gasApiUrl && typeof fetchGasData === 'function') {
      fetchGasData(false);
    }
  } catch (err) {
    console.error('DOMContentLoaded boot error:', err);
  }
});
