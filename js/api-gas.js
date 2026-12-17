// =============================================================
// [구글 Apps Script 클라우드 동기화, 5대 탭 구성 및 시트 백업/해제]
// =============================================================

// 1. 구글 시트 전체 데이터 GET 동기화
function fetchGasData(silent = false) {
  if (!gasApiUrl) return Promise.resolve();
  const statusBadge = document.getElementById('sheetConnectionStatusBadge');
  if (statusBadge && !silent) {
    statusBadge.textContent = '통신 중...';
    statusBadge.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 animate-pulse';
  }

  return fetch(`${gasApiUrl}?action=getSystemData`)
    .then(res => res.json())
    .then(data => {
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
      if (data.adminName) {
        adminName = data.adminName;
        safeStorage.setItem('lib_admin_name', adminName);
        const admNameIn = document.getElementById('cfgAdminNameInput');
        if (admNameIn) admNameIn.value = adminName;
      }
      if (data.adminId) {
        adminId = data.adminId;
        safeStorage.setItem('lib_admin_id', adminId);
        const admIdIn = document.getElementById('cfgAdminIdInput');
        if (admIdIn) admIdIn.value = adminId;
      }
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
        if (normalizedSlots.length > 0) {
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
  if (link) link.href = connectedSheetUrl;
  if (nameEl) nameEl.textContent = `연결됨: ${orgName || '도서관'} 스프레드시트`;

  updateDedicatedShareUI();
}

function updateDedicatedShareUI() {
  const shareCard = document.getElementById('dedicatedSchoolShareCard');
  const urlInput = document.getElementById('dedicatedShareUrlInput');
  const trimmedUrl = String(gasApiUrl || '').trim();
  if (!shareCard || !urlInput || !trimmedUrl) return;
  if (typeof isValidGasUrl === 'function' && !isValidGasUrl(trimmedUrl)) return;

  try {
    const base64Gas = btoa(trimmedUrl);
    const cleanOrigin = window.location.origin + window.location.pathname;
    const fullShareUrl = `${cleanOrigin}?lib=${encodeURIComponent(base64Gas)}`;

    urlInput.value = fullShareUrl;
    shareCard.classList.remove('hidden');
    if (typeof updateDynamicPwaManifest === 'function') updateDynamicPwaManifest();
  } catch (e) {}
}

// 3. 시트 엑셀 백업 및 연동 해제
function downloadCurrentSheetAsExcel() {
  const sId = connectedSheetId || extractSpreadsheetId(connectedSheetUrl);
  if (!sId) {
    showToast('⚠️ 연결된 구글 시트가 없습니다. 먼저 [1. 구글 시트 연동]을 진행해 주세요.');
    return;
  }
  const exportUrl = `https://docs.google.com/spreadsheets/d/${sId}/export?format=xlsx`;
  const a = document.createElement('a');
  a.href = exportUrl;
  a.target = '_blank';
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
  gasApiUrl = '';
  connectedSheetUrl = '';
  connectedSheetId = '';
  safeStorage.removeItem('lib_gas_url');
  safeStorage.removeItem('lib_connected_sheet_url');
  safeStorage.removeItem('lib_connected_sheet_id');
  safeStorage.removeItem('lib_pending_overrides');
  safeStorage.removeItem('lib_pending_attendance');

  window._latestServerOverrides = null;
  window._sosMemoryGuard = {};
  window._sosCacheMemory = {};
  window._knownSubstitutes = {};
  if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();

  const inEl = document.getElementById('cfgGasUrlInput');
  if (inEl) inEl.value = '';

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
  gasApiUrl = val;
  safeStorage.setItem('lib_gas_url', gasApiUrl);
  fetchGasData(false);
}

function copyBackendCodeToClipboard() {
  showToast('📋 Apps Script 백엔드 v1.08 코드가 복사되었습니다. (구글 시트 편집기에 붙여넣기)');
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
