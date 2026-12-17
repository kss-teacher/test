// =============================================================
// [메인 애플리케이션 엔트리: 캐시 로드, 탭 전환, 전체 뷰 갱신, 초기화]
// 의존성: config-holidays, state-utils, pwa-env, api-gas, excel-io, sos-engine, views-*
// =============================================================

// 1. 메인 탭 전환 제어
function showTab(tabId, pushHistory = true) {
  if (tabId === 'admin' && !isAdminLoggedIn) {
    openModal('adminLoginModal');
    return;
  }

  currentActiveTab = tabId;

  ['today', 'calendar', 'roster', 'my', 'admin'].forEach(t => {
    const sec = document.getElementById(`tabContent-${t}`);
    const nav = document.getElementById(`navTab-${t}`);
    const mNav = document.getElementById(`mNavTab-${t}`);

    if (sec) {
      if (t === tabId) sec.classList.remove('hidden');
      else sec.classList.add('hidden');
    }

    if (nav) {
      // 도서관 설정 탭의 아이콘·텍스트 수평 정렬 클래스 유지
      const adminFlex = (t === 'admin') ? ' flex items-center space-x-1' : '';
      nav.className = (t === tabId)
        ? `px-3.5 py-2 rounded-lg transition-all bg-white text-slate-900 shadow-2xs${adminFlex}`
        : `px-3.5 py-2 rounded-lg transition-all hover:text-slate-900${adminFlex}`;
    }

    if (mNav) {
      mNav.className = (t === tabId)
        ? 'flex flex-col items-center space-y-0.5 text-amber-600'
        : 'flex flex-col items-center space-y-0.5 text-slate-500';
    }
  });

  if (tabId === 'today' && typeof renderTodaySlots === 'function') {
    renderTodaySlots();
  } else if (tabId === 'calendar' && typeof renderCalendar === 'function') {
    renderCalendar();
  } else if (tabId === 'roster' && typeof renderRosterTable === 'function') {
    renderRosterTable();
  } else if (tabId === 'my' && typeof renderMyTab === 'function') {
    renderMyTab();
  } else if (tabId === 'admin') {
    if (typeof renderTimeSlotsManager === 'function') renderTimeSlotsManager();
    if (typeof renderMembersManagerTable === 'function') renderMembersManagerTable();
    if (typeof updateConnectedSheetUI === 'function') updateConnectedSheetUI();
  }

  if (pushHistory) {
    try {
      history.pushState({ appPage: 'main', tab: tabId }, document.title);
    } catch (e) {}
  }
}

// 2. 전체 뷰 및 설정 폼 일괄 갱신
function renderAllViews() {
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

  // 백그라운드 동기화 중 편집 중인 입력 필드는 덮어쓰지 않도록 보호
  const activeEl = document.activeElement;
  const orgIn = document.getElementById('cfgOrgNameInput');
  if (orgIn && activeEl !== orgIn) orgIn.value = orgName;
  const cycIn = document.getElementById('cfgCycleTypeSelect');
  if (cycIn && activeEl !== cycIn) cycIn.value = cycleType;
  const capInput = document.getElementById('cfgSlotCapacityInput');
  if (capInput && activeEl !== capInput) capInput.value = slotCapacity;
  const cDateIn = document.getElementById('cfgCycleBaseDateInput');
  if (cDateIn && activeEl !== cDateIn) cDateIn.value = cycleBaseDate;
  const cWeekIn = document.getElementById('cfgCycleBaseWeekSelect');
  if (cWeekIn && activeEl !== cWeekIn) cWeekIn.value = String(cycleBaseWeek);

  const holidayCheck = document.getElementById('cfgAutoHolidaysCheck');
  if (holidayCheck) holidayCheck.checked = autoHolidaysClose;
  const opDays = Array.isArray(operatingDays) ? operatingDays : [];
  document.querySelectorAll('.cfg-day-check').forEach(cb => {
    cb.checked = opDays.includes(cb.value);
  });

  if (typeof updateConnectedSheetUI === 'function') updateConnectedSheetUI();
  if (typeof updateCycleCalibrationPreview === 'function') updateCycleCalibrationPreview();
}

// 3. 로컬스토리지 캐시 및 설정 복원
function _safeParseStoredJson(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}

function loadStoredCache() {
  orgName = safeStorage.getItem('lib_org_name') || orgName;
  adminName = safeStorage.getItem('lib_admin_name') || adminName;
  adminId = safeStorage.getItem('lib_admin_id') || adminId;
  adminPw = safeStorage.getItem('lib_admin_pw') || 'admin1234';
  if (adminPw === '1234' || adminPw === 'admin') {
    adminPw = 'admin1234';
    safeStorage.setItem('lib_admin_pw', adminPw);
  }

  cycleType = safeStorage.getItem('lib_cycle_type') || cycleType;
  gasApiUrl = String(safeStorage.getItem('lib_gas_url') || '').trim();
  if (gasApiUrl && typeof isValidGasUrl === 'function' && !isValidGasUrl(gasApiUrl)) {
    gasApiUrl = '';
    safeStorage.removeItem('lib_gas_url');
  }
  connectedSheetUrl = String(safeStorage.getItem('lib_connected_sheet_url') || '').trim();
  connectedSheetId = String(safeStorage.getItem('lib_connected_sheet_id') || '').trim();

  const sCap = safeStorage.getItem('lib_slot_capacity');
  if (sCap) slotCapacity = Math.max(1, parseInt(sCap, 10) || slotCapacity);

  const sDays = _safeParseStoredJson(safeStorage.getItem('lib_operating_days'));
  if (Array.isArray(sDays)) operatingDays = sDays;

  const sAutoHol = safeStorage.getItem('lib_auto_holidays');
  if (sAutoHol !== null) autoHolidaysClose = (sAutoHol === 'true');

  cycleBaseDate = safeStorage.getItem('lib_cycle_base_date') || cycleBaseDate;
  const sBaseW = safeStorage.getItem('lib_cycle_base_week');
  if (sBaseW) cycleBaseWeek = Math.max(1, parseInt(sBaseW, 10) || 1);

  const sSlots = _safeParseStoredJson(safeStorage.getItem('lib_time_slots'));
  if (Array.isArray(sSlots) && sSlots.length > 0) timeSlots = sSlots;

  const sMem = _safeParseStoredJson(safeStorage.getItem('lib_cache_members'));
  if (Array.isArray(sMem)) membersData = sMem;

  const sRos = _safeParseStoredJson(safeStorage.getItem('lib_cache_roster'));
  if (Array.isArray(sRos)) rosterData = sRos;

  const sOver = _safeParseStoredJson(safeStorage.getItem('lib_cache_overrides'));
  if (sOver && typeof sOver === 'object' && !Array.isArray(sOver)) overrideLog = sOver;

  const sAtt = _safeParseStoredJson(safeStorage.getItem('lib_cache_attendance'));
  if (sAtt && typeof sAtt === 'object' && !Array.isArray(sAtt)) attendanceLog = sAtt;

  const topName = document.getElementById('topBarOrgName');
  if (topName) topName.textContent = orgName;
  const covName = document.getElementById('coverOrgName');
  if (covName) covName.textContent = orgName;
  const orgIn = document.getElementById('cfgOrgNameInput');
  if (orgIn) orgIn.value = orgName;
  const cycIn = document.getElementById('cfgCycleTypeSelect');
  if (cycIn) cycIn.value = cycleType;
  const gasIn = document.getElementById('cfgGasUrlInput');
  if (gasIn) gasIn.value = gasApiUrl;
  const admNameIn = document.getElementById('cfgAdminNameInput');
  if (admNameIn) admNameIn.value = adminName;
  const admIdIn = document.getElementById('cfgAdminIdInput');
  if (admIdIn) admIdIn.value = adminId;
  const cDateIn = document.getElementById('cfgCycleBaseDateInput');
  if (cDateIn) cDateIn.value = cycleBaseDate;
  const cWeekIn = document.getElementById('cfgCycleBaseWeekSelect');
  if (cWeekIn) cWeekIn.value = String(cycleBaseWeek);
}

// 4. 시스템 기동 초기화 (순차적 무결성 체결)
window.addEventListener('DOMContentLoaded', function () {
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

  // 확정 기동 시퀀스: 캐시 복원 -> URL 시트키 -> SOS 보호 큐 -> 환경/UI -> 게이트 -> 서버 동기화
  loadStoredCache();
  if (typeof initUrlParameters === 'function') initUrlParameters();
  if (typeof bootSosSyncGuard === 'function') bootSosSyncGuard();
  if (typeof initNavigationHistory === 'function') initNavigationHistory();
  if (typeof initExcelDragAndDrop === 'function') initExcelDragAndDrop();
  if (typeof initPwaInstallEngine === 'function') initPwaInstallEngine();
  if (typeof updateCycleCalibrationPreview === 'function') updateCycleCalibrationPreview();
  renderAllViews();

  if (typeof initGateModal === 'function') initGateModal();

  if (gasApiUrl && typeof fetchGasData === 'function') {
    fetchGasData(false);
  }
});
