// =============================================================
// [구글 Apps Script 클라우드 동기화, 5대 탭 구성 및 시트 백업/해제]
// =============================================================

// 1. 구글 시트 전체 데이터 GET 동기화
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

  return fetch(`${reqGasUrl}?action=getSystemData`)
    .then(res => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then(data => {
      // 요청 도중 연동 해제·학교 전환 또는 더 최신 요청이 발생한 경우 이전 응답 폐기
      if (String(gasApiUrl || '').trim() !== reqGasUrl || reqSeq !== window._gasFetchSeq) return;
      if (!data || typeof data !== 'object') return;

      if (data.spreadsheetUrl) {
        connectedSheetUrl = data.spreadsheetUrl;
        safeStorage.setItem('lib_connected_sheet_url', connectedSheetUrl);
      }
      if (data.spreadsheetId) {
        connectedSheetId = data.spreadsheetId;
        safeStorage.setItem('lib_connected_sheet_id', connectedSheetId);
      }
      updateConnectedSheetUI();

      if (data.libraryName) { orgName = data.libraryName; safeStorage.setItem('lib_org_name', orgName); }
      const activeEl = document.activeElement;
      if (data.adminName) {
        adminName = data.adminName;
        safeStorage.setItem('lib_admin_name', adminName);
        const admNameIn = document.getElementById('cfgAdminNameInput');
        if (admNameIn && activeEl !== admNameIn) admNameIn.value = adminName;
      }
      if (data.adminId) {
        adminId = data.adminId;
        safeStorage.setItem('lib_admin_id', adminId);
        const admIdIn = document.getElementById('cfgAdminIdInput');
        if (admIdIn && activeEl !== admIdIn) admIdIn.value = adminId;
      }
      // 주의: 기존 클라이언트 인증 호환 유지 (서버 토큰 인증 전환 시 백엔드 응답에서 제외 권장)
      if (data.adminPassword) { adminPw = data.adminPassword; safeStorage.setItem('lib_admin_pw', adminPw); }
      if (data.cycleType) { cycleType = data.cycleType; safeStorage.setItem('lib_cycle_type', cycleType); }
      if (data.slotCapacity) {
        slotCapacity = parseInt(data.slotCapacity, 10) || slotCapacity;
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
      if (data.cycleBaseDate) { cycleBaseDate = data.cycleBaseDate; safeStorage.setItem('lib_cycle_base_date', cycleBaseDate); }
      if (data.cycleBaseWeek) {
        cycleBaseWeek = parseInt(data.cycleBaseWeek, 10) || 1;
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

      if (Array.isArray(data.members)) {
        membersData = data.members;
        safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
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
        const mergedAttendance = { ...data.attendance };
        let pendingMap = {};
        try {
          pendingMap = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
        } catch (e) {}

        let hasPendingChanges = false;
        Object.keys(pendingMap).forEach(pKey => {
          const pRec = pendingMap[pKey];
          const serverRec = mergedAttendance[pKey] || (pRec.name ? mergedAttendance[`${pRec.date}_${pRec.time}_${pRec.name}`] : null);
          if (serverRec && serverRec.status === pRec.status) {
            delete pendingMap[pKey];
            hasPendingChanges = true;
          } else if (pRec && pRec.status === 'O') {
            mergedAttendance[pKey] = pRec;
            if (pRec.name && pRec.name !== '공석') {
              mergedAttendance[`${pRec.date}_${pRec.time}_${pRec.name}`] = pRec;
            }
            fetch(gasApiUrl, {
              method: 'POST',
              mode: 'no-cors',
              keepalive: true,
              headers: { 'Content-Type': 'text/plain;charset=utf-8' },
              body: JSON.stringify({
                action: 'saveAttendanceCheck',
                slotKey: pRec.slotKey,
                date: pRec.date,
                time: pRec.time,
                roleIdx: pRec.roleIdx,
                name: pRec.name,
                status: 'O',
                isAdmin: false
              })
            }).catch(() => {});
          }
        });

        if (hasPendingChanges) {
          safeStorage.setItem('lib_pending_attendance', JSON.stringify(pendingMap));
        }
        attendanceLog = mergedAttendance;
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
    })
    .catch(() => {
      if (String(gasApiUrl || '').trim() !== reqGasUrl || reqSeq !== window._gasFetchSeq) return;
      if (statusBadge && !silent) {
        statusBadge.textContent = '연결 대기';
        statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-500';
      }
    });
}

// 2. 연결 시트 UI 및 배포 URL 갱신
function extractSpreadsheetId(url) {
  if (!url) return '';
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  return m ? m[1] : '';
}

function updateConnectedSheetUI() {
  const card = document.getElementById('connectedSheetCard');
  const link = document.getElementById('connectedSheetLink');
  const nameEl = document.getElementById('connectedSheetName');
  if (!card || !connectedSheetUrl) return;

  card.classList.remove('hidden');
  if (link) {
    link.href = /^https:\/\//i.test(String(connectedSheetUrl).trim()) ? String(connectedSheetUrl).trim() : '#';
  }
  if (nameEl) nameEl.textContent = `연결됨: ${orgName || '도서관'} 스프레드시트`;

  updateDedicatedShareUI();
}

function updateDedicatedShareUI() {
  const shareCard = document.getElementById('dedicatedSchoolShareCard');
  const urlInput = document.getElementById('dedicatedShareUrlInput');
  const trimmedUrl = String(gasApiUrl || '').trim();
  if (!shareCard || !urlInput || !trimmedUrl) return;
  if (typeof isValidGasUrl === 'function' && !isValidGasUrl(trimmedUrl)) return;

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

// 3. 시트 엑셀 백업 및 연동 해제
function downloadCurrentSheetAsExcel() {
  const sId = connectedSheetId || extractSpreadsheetId(connectedSheetUrl);
  if (!sId || !/^[a-zA-Z0-9-_]+$/.test(sId)) {
    showToast('⚠️ 연결된 구글 시트가 없습니다. 먼저 [1. 구글 시트 연동]을 진행해 주세요.');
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
  // 진행 중인 이전 시트 GET 응답 무효화
  window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;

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

  const card = document.getElementById('connectedSheetCard');
  if (card) card.classList.add('hidden');

  const dedicatedCard = document.getElementById('dedicatedSchoolShareCard');
  if (dedicatedCard) dedicatedCard.classList.add('hidden');

  if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
  showToast('🔌 구글 스프레드시트 연동이 해제되었습니다. 원본 시트는 드라이브에 안전하게 보존되었습니다.');
}

// 4. 구글 시트 POST 동기화 및 5대 탭 자동 구성
function postGasAction(payload) {
  if (!gasApiUrl) return Promise.resolve();
  return fetch(gasApiUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  }).catch(() => {});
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

  // 진행 중인 이전 시트 GET 응답 무효화
  window._gasFetchSeq = (window._gasFetchSeq || 0) + 1;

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
    showToast('🔄 다른 학교 시트가 연결되어 이전 캐시·대기 큐·로그인 상태를 초기화했습니다.');
  }

  fetchGasData(false);
}

// Apps Script 백엔드 코드(v1.19 프론트엔드 전체 액션 호환 템플릿) 생성
function buildGasBackendCode() {
  return [
    "// =============================================================",
    "// 꿈빛 (Ggumbit) v1.19 호환 Google Apps Script 백엔드 (Code.gs)",
    "// 주의: 기존 v1.08 시트에서 교체 전 반드시 엑셀 백업 및 탭명을 확인하세요.",
    "// 보안 참고: 현재 프론트엔드 호환을 위해 B5 비밀번호를 조회 응답에 포함합니다.",
    "// =============================================================",
    "",
    "var TZ = 'Asia/Seoul';",
    "var SHEET_CONFIG = '시스템 설정';",
    "var SHEET_MEMBERS = '봉사자 정보';",
    "var SHEET_ROSTER = '봉사자 순번';",
    "var SHEET_OVERRIDES = '대타 및 긴급구인';",
    "var SHEET_ATTENDANCE = '출석 기록';",
    "",
    "function testSystem() {",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  ensureStandardSheets_(2);",
    "  Logger.log('꿈빛 백엔드 권한 승인 및 표준 탭 점검 완료: ' + ss.getName());",
    "}",
    "",
    "function doGet(e) {",
    "  try {",
    "    var action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action) : 'getSystemData';",
    "    if (action === 'getSystemData') {",
    "      return jsonResponse_(buildSystemData_());",
    "    }",
    "    return jsonResponse_({ status: 'error', message: 'Unknown GET action: ' + action });",
    "  } catch (err) {",
    "    return jsonResponse_({ status: 'error', message: String(err && err.message || err) });",
    "  }",
    "}",
    "",
    "function doPost(e) {",
    "  var lock = LockService.getScriptLock();",
    "  var hasLock = lock.tryLock(10000);",
    "  if (!hasLock) {",
    "    return jsonResponse_({ status: 'error', message: '요청이 몰려 있습니다. 잠시 후 다시 시도해 주세요.' });",
    "  }",
    "  try {",
    "    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';",
    "    var body = JSON.parse(raw);",
    "    var action = String(body.action || '').trim();",
    "    var cap = Math.max(1, parseInt(body.slotCapacity, 10) || 2);",
    "",
    "    if (action === 'setupStandardSheets') {",
    "      ensureStandardSheets_(cap);",
    "      return jsonResponse_({ status: 'success', message: '표준 탭 구성 완료' });",
    "    }",
    "    if (action === 'saveSystemConfig') {",
    "      saveSystemConfig_(body);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveAdminAccount') {",
    "      saveAdminAccount_(body);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveExcelBatch') {",
    "      ensureStandardSheets_(cap);",
    "      if (Array.isArray(body.members)) replaceMembers_(body.members);",
    "      if (Array.isArray(body.roster)) replaceRoster_(body.roster, cap);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveMembers') {",
    "      ensureStandardSheets_(cap);",
    "      replaceMembers_(Array.isArray(body.members) ? body.members : []);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'saveRoster') {",
    "      ensureStandardSheets_(cap);",
    "      replaceRoster_(Array.isArray(body.roster) ? body.roster : [], cap);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'setOverride') {",
    "      setOverride_(body.slotKey, body.data || {});",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'requestSOS') {",
    "      setOverride_(body.slotKey, { status: 'SOS_OPEN', requester: body.origWorker || '공석', substitute: '', reason: '긴급 구인' });",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'cancelSOS') {",
    "      setOverride_(body.slotKey, { status: 'RESET' });",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'applySOS') {",
    "      return jsonResponse_(applySos_(body.slotKey, body.applicantName));",
    "    }",
    "    if (action === 'saveAttendanceCheck') {",
    "      return jsonResponse_(saveAttendance_(body));",
    "    }",
    "    if (action === 'createMonthlySheet') {",
    "      createMonthlySheet_(body);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    if (action === 'resetNewSemester') {",
    "      resetNewSemester_(cap);",
    "      return jsonResponse_({ status: 'success' });",
    "    }",
    "    return jsonResponse_({ status: 'error', message: 'Unknown POST action: ' + action });",
    "  } catch (err) {",
    "    return jsonResponse_({ status: 'error', message: String(err && err.message || err) });",
    "  } finally {",
    "    lock.releaseLock();",
    "  }",
    "}",
    "",
    "function jsonResponse_(obj) {",
    "  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);",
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
    "      ['관리자 비밀번호', 'admin1234', 'B5 (분실 시 직접 확인/수정)'],",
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
    "function buildSystemData_() {",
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
    "  var memSh = ss.getSheetByName(SHEET_MEMBERS);",
    "  var members = [];",
    "  if (memSh.getLastRow() >= 2) {",
    "    var mRows = memSh.getRange(2, 1, memSh.getLastRow() - 1, 3).getValues();",
    "    for (var mi = 0; mi < mRows.length; mi++) {",
    "      var mName = String(mRows[mi][1] || '').trim();",
    "      if (!mName) continue;",
    "      members.push({ id: Number(mRows[mi][0]) || (mi + 1), name: mName, phone: String(mRows[mi][2] || '').trim() });",
    "    }",
    "  }",
    "",
    "  var rosSh = ss.getSheetByName(SHEET_ROSTER);",
    "  var roster = [];",
    "  if (rosSh.getLastRow() >= 2 && rosSh.getLastColumn() >= 4) {",
    "    var rCols = Math.max(6, rosSh.getLastColumn());",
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
    "      var aRec = { slotKey: aKey, date: aDate, time: aTime, roleIdx: aRole, name: aName, status: aStatus };",
    "      attendance[aKey] = aRec;",
    "      if (aName && aName !== '공석' && aDate && aTime) {",
    "        attendance[aDate + '_' + aTime + '_' + aName] = aRec;",
    "      }",
    "    }",
    "  }",
    "",
    "  return {",
    "    spreadsheetUrl: ss.getUrl(),",
    "    spreadsheetId: ss.getId(),",
    "    serverTodayKst: Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'),",
    "    libraryName: String(vals[0][0] || '꿈빛도서관').trim(),",
    "    adminName: String(vals[1][0] || '사서교사').trim(),",
    "    adminId: String(vals[2][0] || 'admin').trim(),",
    "    adminPassword: String(vals[3][0] || 'admin1234').trim(),",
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
    "function saveSystemConfig_(body) {",
    "  ensureStandardSheets_(body.slotCapacity || 2);",
    "  var cfgSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);",
    "  cfgSh.getRange('B2:B12').setNumberFormat('@');",
    "  if (body.libraryName) cfgSh.getRange('B2').setValue(String(body.libraryName).trim());",
    "  if (body.adminName) cfgSh.getRange('B3').setValue(String(body.adminName).trim());",
    "  if (body.adminId) cfgSh.getRange('B4').setValue(String(body.adminId).trim());",
    "  if (body.adminPassword !== undefined && String(body.adminPassword).trim() !== '') {",
    "    cfgSh.getRange('B5').setValue(String(body.adminPassword).trim());",
    "  }",
    "  if (body.cycleType) cfgSh.getRange('B6').setValue(String(body.cycleType).trim());",
    "  if (body.cycleBaseDate) cfgSh.getRange('B7').setValue(String(body.cycleBaseDate).trim());",
    "  if (body.cycleBaseWeek) cfgSh.getRange('B8').setValue(String(parseInt(body.cycleBaseWeek, 10) || 1));",
    "  if (body.slotCapacity) cfgSh.getRange('B9').setValue(String(Math.max(1, parseInt(body.slotCapacity, 10) || 2)));",
    "  if (Array.isArray(body.operatingDays)) cfgSh.getRange('B10').setValue(body.operatingDays.join(','));",
    "  if (body.autoHolidaysClose !== undefined) cfgSh.getRange('B11').setValue(body.autoHolidaysClose ? 'true' : 'false');",
    "  if (Array.isArray(body.timeSlots)) cfgSh.getRange('B12').setValue(JSON.stringify(body.timeSlots));",
    "}",
    "",
    "function saveAdminAccount_(body) {",
    "  ensureStandardSheets_(2);",
    "  var cfgSh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);",
    "  cfgSh.getRange('B2:B5').setNumberFormat('@');",
    "  if (body.libraryName) cfgSh.getRange('B2').setValue(String(body.libraryName).trim());",
    "  if (body.adminName) cfgSh.getRange('B3').setValue(String(body.adminName).trim());",
    "  if (body.adminId) cfgSh.getRange('B4').setValue(String(body.adminId).trim());",
    "  if (body.adminPassword !== undefined && String(body.adminPassword).trim() !== '') {",
    "    cfgSh.getRange('B5').setValue(String(body.adminPassword).trim());",
    "  }",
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
    "  var cap = Math.max(2, parseInt(slotCapacity, 10) || 2);",
    "  for (var ri = 0; ri < roster.length; ri++) {",
    "    var obj = roster[ri] || {};",
    "    Object.keys(obj).forEach(function (k) {",
    "      var m = k.match(/^name(\\d+)$/);",
    "      if (m) cap = Math.max(cap, parseInt(m[1], 10));",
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
    "function applySos_(slotKey, applicantName) {",
    "  var sk = String(slotKey || '').trim();",
    "  var applicant = String(applicantName || '').trim();",
    "  if (!sk || !applicant) return { status: 'error', message: '지원 정보를 확인해 주세요.' };",
    "  var sh = getOrCreateSheet_(SHEET_OVERRIDES, ['슬롯키', '상태', '요청자', '대타', '사유', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  if (rowIdx < 0) return { status: 'error', message: '마감되었습니다. 지원 감사합니다.' };",
    "  var cur = sh.getRange(rowIdx, 1, 1, 6).getValues()[0];",
    "  if (String(cur[1] || '').trim().toUpperCase() !== 'SOS_OPEN' || String(cur[3] || '').trim()) {",
    "    return { status: 'error', message: '마감되었습니다. 지원 감사합니다.' };",
    "  }",
    "  var nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  sh.getRange(rowIdx, 1, 1, 6).setValues([[sk, 'ACCEPTED', String(cur[2] || '공석'), applicant, '긴급 구인 지원', nowStr]]);",
    "  return { status: 'success', message: '지원 감사합니다. 일정표를 확인해주세요.' };",
    "}",
    "",
    "function saveAttendance_(body) {",
    "  var sk = String(body.slotKey || '').trim();",
    "  if (!sk) return { status: 'error', message: '잘못된 슬롯 정보입니다.' };",
    "  var dateStr = formatDateCell_(body.date || '');",
    "  var timeStr = normalizeTimeStr_(body.time || '');",
    "  var statusVal = String(body.status || 'X').trim().toUpperCase() === 'O' ? 'O' : 'X';",
    "  var isAdmin = (body.isAdmin === true || body.isAdmin === 'true');",
    "  var todayKst = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd');",
    "  if (!isAdmin) {",
    "    if (dateStr !== todayKst) return { status: 'error', message: '당일 일정에만 출석을 확인할 수 있습니다.' };",
    "    if (statusVal !== 'O') return { status: 'error', message: '출석 취소는 관리자만 가능합니다.' };",
    "  }",
    "  var sh = getOrCreateSheet_(SHEET_ATTENDANCE, ['슬롯키', '일자', '시간', '역할', '성함', '출석상태', '수정시각']);",
    "  var rowIdx = findRowByKey_(sh, sk);",
    "  var nowStr = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');",
    "  var vals = [sk, dateStr, timeStr, String(body.roleIdx || '1'), String(body.name || '').trim(), statusVal, nowStr];",
    "  if (rowIdx > 0) {",
    "    sh.getRange(rowIdx, 2, 1, 2).setNumberFormat('@');",
    "    sh.getRange(rowIdx, 1, 1, 7).setValues([vals]);",
    "  } else {",
    "    var targetRow = sh.getLastRow() + 1;",
    "    sh.getRange(targetRow, 2, 1, 2).setNumberFormat('@');",
    "    sh.getRange(targetRow, 1, 1, 7).setValues([vals]);",
    "  }",
    "  return { status: 'success' };",
    "}",
    "",
    "function createMonthlySheet_(body) {",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  var cap = Math.max(1, parseInt(body.slotCapacity, 10) || 2);",
    "  var ym = body.year + '-' + ('0' + body.month).slice(-2);",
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
    "}",
    "",
    "function resetNewSemester_(slotCapacity) {",
    "  ensureStandardSheets_(slotCapacity);",
    "  var ss = SpreadsheetApp.getActiveSpreadsheet();",
    "  [SHEET_MEMBERS, SHEET_ROSTER, SHEET_OVERRIDES, SHEET_ATTENDANCE].forEach(function (name) {",
    "    var sh = ss.getSheetByName(name);",
    "    if (sh && sh.getLastRow() >= 2) sh.deleteRows(2, sh.getLastRow() - 1);",
    "  });",
    "}"
  ].join('\n');
}

function copyBackendCodeToClipboard() {
  const codeText = buildGasBackendCode();
  const successMsg = '📋 Apps Script 백엔드 코드(v1.19 호환)가 복사되었습니다. 시트의 편집기에 붙여넣고 저장 후 재배포해 주세요.';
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

function syncExcelBatchToGas(members, roster) {
  if (!gasApiUrl) return;
  showToast('⏳ 구글 시트로 엑셀 데이터를 일괄 전송 중입니다...');
  fetch(gasApiUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'saveExcelBatch',
      slotCapacity: slotCapacity,
      members: members,
      roster: roster
    })
  }).then(() => {
    showToast('🟢 구글 시트 [봉사자 정보]와 [봉사자 순번] 2개 탭이 깔끔하게 덮어씌워졌습니다!');
  }).catch(() => {
    showToast('⚠️ 전송 요청 완료 (네트워크 상태 확인)');
  });
}

function syncMembersToGas(mList) {
  postGasAction({ action: 'saveMembers', members: mList });
}

function syncRosterToGas(rList) {
  postGasAction({ action: 'saveRoster', slotCapacity: slotCapacity, roster: rList });
}

function triggerSetupSheetsFromUI() {
  if (!gasApiUrl) {
    showToast('먼저 Apps Script 웹 앱 URL을 등록해 주세요.');
    return;
  }
  showToast('⏳ 표준 5대 탭 자동 구성을 진행 중입니다...');
  fetch(gasApiUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'setupStandardSheets', slotCapacity: slotCapacity })
  }).then(() => {
    showToast('🎉 표준 5대 탭 구성 요청이 완료되었습니다.');
    fetchGasData();
  }).catch(() => {
    showToast('탭 구성 통신 완료');
  });
}
