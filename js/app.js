// =============================================================
// [메인 애플리케이션 엔트리: 캐시 로드, 탭 전환, 전체 뷰 갱신, 초기화]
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
      nav.className = (t === tabId)
        ? 'px-3.5 py-2 rounded-lg transition-all bg-white text-slate-900 shadow-2xs'
        : 'px-3.5 py-2 rounded-lg transition-all hover:text-slate-900';
    }

    if (mNav) {
      mNav.className = (t === tabId)
        ? 'flex flex-col items-center space-y-0.5 text-amber-600'
        : 'flex flex-col items-center space-y-0.5 text-slate-500';
    }
  });

  if (tabId === 'today' && typeof renderTodaySlots === 'function') renderTodaySlots();
  else if (tabId === 'calendar' && typeof renderCalendar === 'function') renderCalendar();
  else if (tabId === 'roster' && typeof renderRosterTable === 'function') renderRosterTable();
  else if (tabId === 'my' && typeof renderMyTab === 'function') renderMyTab();

  if (pushHistory) {
    try {
      history.pushState({ appPage: 'main', tab: tabId }, document.title);
    } catch (e) {}
  }
}

// 2. 전체 뷰 일괄 갱신
function renderAllViews() {
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof renderMyTab === 'function') renderMyTab();
  if (typeof renderTimeSlotsManager === 'function') renderTimeSlotsManager();
  if (typeof renderMembersManagerTable === 'function') renderMembersManagerTable();

  const capInput = document.getElementById('cfgSlotCapacityInput');
  if (capInput) capInput.value = slotCapacity;
  const holidayCheck = document.getElementById('cfgAutoHolidaysCheck');
  if (holidayCheck) holidayCheck.checked = autoHolidaysClose;
  document.querySelectorAll('.cfg-day-check').forEach(cb => {
    cb.checked = operatingDays.includes(cb.value);
  });

  if (typeof updateConnectedSheetUI === 'function') updateConnectedSheetUI();
}

// 3. 로컬스토리지 캐시 및 설정 복원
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
  gasApiUrl = safeStorage.getItem('lib_gas_url') || '';
  connectedSheetUrl = safeStorage.getItem('lib_connected_sheet_url') || '';
  connectedSheetId = safeStorage.getItem('lib_connected_sheet_id') || '';

  const sCap = safeStorage.getItem('lib_slot_capacity');
  if (sCap) slotCapacity = parseInt(sCap, 10) || slotCapacity;

  const sDays = safeStorage.getItem('lib_operating_days');
  if (sDays) { try { operatingDays = JSON.parse(sDays); } catch (e) {} }

  const sAutoHol = safeStorage.getItem('lib_auto_holidays');
  if (sAutoHol !== null) autoHolidaysClose = (sAutoHol === 'true');

  cycleBaseDate = safeStorage.getItem('lib_cycle_base_date') || cycleBaseDate;
  const sBaseW = safeStorage.getItem('lib_cycle_base_week');
  if (sBaseW) cycleBaseWeek = parseInt(sBaseW, 10) || 1;

  const sSlots = safeStorage.getItem('lib_time_slots');
  if (sSlots) { try { timeSlots = JSON.parse(sSlots); } catch (e) {} }

  const sMem = safeStorage.getItem('lib_cache_members');
  if (sMem) { try { membersData = JSON.parse(sMem); } catch (e) {} }

  const sRos = safeStorage.getItem('lib_cache_roster');
  if (sRos) { try { rosterData = JSON.parse(sRos); } catch (e) {} }

  const sOver = safeStorage.getItem('lib_cache_overrides');
  if (sOver) { try { overrideLog = JSON.parse(sOver); } catch (e) {} }

  const sAtt = safeStorage.getItem('lib_cache_attendance');
  if (sAtt) { try { attendanceLog = JSON.parse(sAtt); } catch (e) {} }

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
  currentDateStr = formatDate(new Date());
  loadStoredCache();
  if (typeof initUrlParameters === 'function') initUrlParameters();
  if (typeof initNavigationHistory === 'function') initNavigationHistory();
  if (typeof initExcelDragAndDrop === 'function') initExcelDragAndDrop();
  if (typeof initPwaInstallEngine === 'function') initPwaInstallEngine();
  if (typeof updateCycleCalibrationPreview === 'function') updateCycleCalibrationPreview();
  renderAllViews();

  if (typeof initGateModal === 'function') initGateModal();

  if (gasApiUrl && typeof fetchGasData === 'function') {
    fetchGasData();
  }
});
