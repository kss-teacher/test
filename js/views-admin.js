// =============================================================
// [관리자 뷰: 인증, 설정 아코디언, 시간대 빌더, 명부/일정 배정, 초기화]
// =============================================================

let scheduleAssignActiveWeek = 1;

// 1. 관리자 로그인/로그아웃 및 계정 관리
function handleAdminHeaderButtonClick() {
  if (isAdminLoggedIn) {
    isAdminLoggedIn = false;
    document.getElementById('adminHeaderBtnText').textContent = '관리자';
    showToast('관리자 모드에서 로그아웃되었습니다.');
    if (currentActiveTab === 'admin') {
      showTab('today');
    } else if (typeof renderAllViews === 'function') {
      renderAllViews();
    }
  } else {
    openModal('adminLoginModal');
  }
}

function executeAdminLogin() {
  const idInput = document.getElementById('adminLoginIdInput');
  const pwInput = document.getElementById('adminLoginPwInput');
  const inputId = idInput ? idInput.value.trim() : '';
  const inputPw = pwInput ? pwInput.value.trim() : '';

  if (inputId === adminId && inputPw === adminPw) {
    isAdminLoggedIn = true;
    closeModal('adminLoginModal');
    document.getElementById('adminHeaderBtnText').textContent = '로그아웃';
    showToast('👑 사서 관리자로 인증되었습니다.');
    showTab('admin');
    if (typeof renderAllViews === 'function') renderAllViews();
  } else {
    showToast('⚠️ 아이디 또는 비밀번호가 올바르지 않습니다.');
  }
}

function saveAdminCredentialsFromUI() {
  const nameIn = document.getElementById('cfgAdminNameInput');
  const idIn = document.getElementById('cfgAdminIdInput');
  const pwIn = document.getElementById('cfgAdminPwInput');
  const newName = nameIn ? nameIn.value.trim() : '';
  const newId = idIn ? idIn.value.trim() : '';
  const newPw = pwIn ? pwIn.value.trim() : '';

  if (newName) { adminName = newName; safeStorage.setItem('lib_admin_name', adminName); }
  if (newId) { adminId = newId; safeStorage.setItem('lib_admin_id', adminId); }
  if (newPw) { adminPw = newPw; safeStorage.setItem('lib_admin_pw', adminPw); }

  showToast('관리자 계정 정보가 로컬 및 구글 시트에 안전하게 저장되었습니다.');
  if (pwIn) pwIn.value = '';

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'saveAdminAccount',
        libraryName: orgName,
        adminName: adminName,
        adminId: adminId,
        adminPassword: adminPw
      })
    }).catch(() => {});
  }
}

// 2. 도서관 설정 아코디언 및 기본 운영 설정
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
    input.value = formatDate(new Date());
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
  previewEl.innerHTML = `💡 <b>${dVal}</b>이 속한 주를 <b>${wVal}주차</b>로 설정하여 전역 주차 순환이 정렬됩니다.`;
}

function saveBasicSettingsFromUI() {
  const orgInput = document.getElementById('cfgOrgNameInput');
  const cycleSelect = document.getElementById('cfgCycleTypeSelect');
  const capInput = document.getElementById('cfgSlotCapacityInput');
  const holidayCheck = document.getElementById('cfgAutoHolidaysCheck');
  const baseDateInput = document.getElementById('cfgCycleBaseDateInput');
  const baseWeekSelect = document.getElementById('cfgCycleBaseWeekSelect');

  if (orgInput && orgInput.value.trim()) {
    orgName = orgInput.value.trim();
    safeStorage.setItem('lib_org_name', orgName);
  }
  if (cycleSelect && cycleSelect.value) {
    cycleType = cycleSelect.value;
    safeStorage.setItem('lib_cycle_type', cycleType);
  }
  if (capInput && capInput.value) {
    slotCapacity = Math.max(1, parseInt(capInput.value, 10) || 1);
    safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
  }
  if (holidayCheck) {
    autoHolidaysClose = holidayCheck.checked;
    safeStorage.setItem('lib_auto_holidays', String(autoHolidaysClose));
  }

  const dayChecks = document.querySelectorAll('.cfg-day-check:checked');
  operatingDays = Array.from(dayChecks).map(cb => cb.value);
  safeStorage.setItem('lib_operating_days', JSON.stringify(operatingDays));

  if (baseDateInput && baseDateInput.value) {
    cycleBaseDate = baseDateInput.value;
    safeStorage.setItem('lib_cycle_base_date', cycleBaseDate);
  }
  if (baseWeekSelect && baseWeekSelect.value) {
    cycleBaseWeek = parseInt(baseWeekSelect.value, 10) || 1;
    safeStorage.setItem('lib_cycle_base_week', String(cycleBaseWeek));
  }

  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));

  const topOrg = document.getElementById('topBarOrgName');
  const covOrg = document.getElementById('coverOrgName');
  if (topOrg) topOrg.textContent = orgName;
  if (covOrg) covOrg.textContent = orgName;

  showToast(`도서관 기본 운영 설정이 저장되었습니다. (정원: ${slotCapacity}명, ${operatingDays.join(',')} 운영)`);
  if (typeof renderAllViews === 'function') renderAllViews();

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'saveSystemConfig',
        libraryName: orgName,
        adminName: adminName,
        adminId: adminId,
        adminPassword: adminPw,
        cycleType: cycleType,
        cycleBaseDate: cycleBaseDate,
        cycleBaseWeek: cycleBaseWeek,
        slotCapacity: slotCapacity,
        operatingDays: operatingDays,
        autoHolidaysClose: autoHolidaysClose,
        timeSlots: timeSlots
      })
    }).catch(() => {});
  }
}

// 3. 운영 시간대 빌더
function renderTimeSlotsManager() {
  const tbody = document.getElementById('cfgTimeSlotsTableBody');
  if (!tbody) return;

  tbody.innerHTML = timeSlots.map((slot, idx) => {
    const isEditing = (activeEditingSlotId === slot.id);

    if (isEditing) {
      return `
        <tr class="bg-amber-50/70 border-b border-amber-200">
          <td class="p-2.5 text-center font-bold text-amber-700">${idx + 1}</td>
          <td class="p-2.5">
            <input type="text" id="editSlotName_${slot.id}" value="${slot.name}" class="w-full p-1.5 text-xs border border-amber-300 rounded-lg bg-white font-bold">
          </td>
          <td class="p-2.5 text-center">
            <input type="time" id="editSlotStart_${slot.id}" value="${slot.startTime}" class="p-1.5 text-xs border border-amber-300 rounded-lg bg-white font-mono font-bold text-center">
          </td>
          <td class="p-2.5 text-center">
            <input type="time" id="editSlotEnd_${slot.id}" value="${slot.endTime}" class="p-1.5 text-xs border border-amber-300 rounded-lg bg-white font-mono font-bold text-center">
          </td>
          <td class="p-2.5 text-center w-36 min-w-[135px] whitespace-nowrap">
            <div class="inline-flex items-center space-x-1.5 shrink-0">
              <button type="button" onclick="saveEditedTimeSlot('${slot.id}')" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-2xs whitespace-nowrap">저장</button>
              <button type="button" onclick="cancelEditTimeSlot()" class="px-2.5 py-1 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-lg text-xs font-bold whitespace-nowrap">취소</button>
            </div>
          </td>
        </tr>
      `;
    }

    return `
      <tr class="hover:bg-slate-50 transition-colors">
        <td class="p-2.5 text-center font-bold text-slate-400">${idx + 1}</td>
        <td class="p-2.5 font-bold text-slate-800">${slot.name}</td>
        <td class="p-2.5 text-center font-mono font-semibold text-slate-600">${slot.startTime}</td>
        <td class="p-2.5 text-center font-mono font-semibold text-slate-600">${slot.endTime}</td>
        <td class="p-2.5 text-center w-36 min-w-[135px] whitespace-nowrap">
          <div class="inline-flex items-center space-x-2 shrink-0">
            <button type="button" onclick="startEditTimeSlot('${slot.id}')" class="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-xs font-bold transition-colors whitespace-nowrap">
              ✏️ 수정
            </button>
            ${timeSlots.length > 1 ? `
              <button type="button" onclick="deleteTimeSlot('${slot.id}')" class="px-2 py-1 text-rose-500 hover:bg-rose-50 rounded-lg text-xs font-bold transition-colors" title="시간대 삭제">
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
  activeEditingSlotId = slotId;
  renderTimeSlotsManager();
}

function cancelEditTimeSlot() {
  activeEditingSlotId = null;
  renderTimeSlotsManager();
}

function saveEditedTimeSlot(slotId) {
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

  const target = timeSlots.find(s => s.id === slotId);
  if (target) {
    target.name = newName;
    target.startTime = newStart;
    target.endTime = newEnd;
  }

  activeEditingSlotId = null;
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  renderTimeSlotsManager();
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  showToast(`✓ '${newName}' 시간대가 수정되었습니다.`);
}

function showAddTimeSlotRow() {
  const form = document.getElementById('cfgNewTimeSlotForm');
  if (form) form.classList.remove('hidden');
}

function hideAddTimeSlotRow() {
  const form = document.getElementById('cfgNewTimeSlotForm');
  if (form) form.classList.add('hidden');
}

function confirmAddNewTimeSlot() {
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

  timeSlots.push({ id: 't_' + Date.now(), name, startTime: start, endTime: end });
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));

  if (nameInput) nameInput.value = '';
  hideAddTimeSlotRow();
  renderTimeSlotsManager();
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  showToast(`'${name}' 시간대가 추가되었습니다.`);
}

function deleteTimeSlot(slotId) {
  if (timeSlots.length <= 1) {
    showToast('최소 1개 이상의 봉사 시간대가 유지되어야 합니다.');
    return;
  }
  timeSlots = timeSlots.filter(s => s.id !== slotId);
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  renderTimeSlotsManager();
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  showToast('시간대가 삭제되었습니다.');
}

// 4. 봉사위원 명부 관리 모달
function renderMembersManagerTable() {
  const tbody = document.getElementById('membersManagerTableBody');
  if (!tbody) return;

  if (membersData.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="p-4 text-center text-slate-400">등록된 봉사위원이 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = membersData.map((m, idx) => `
    <tr class="hover:bg-slate-50">
      <td class="p-2.5 text-center text-slate-400 font-mono">${idx + 1}</td>
      <td class="p-2.5 font-bold text-slate-800">${m.name}</td>
      <td class="p-2.5 font-mono text-slate-600">${m.phone || '-'}</td>
      <td class="p-2.5 text-center">
        <button type="button" onclick="deleteMember(${m.id})" class="text-rose-500 hover:text-rose-700 font-bold" title="삭제">
          <i class="fa-solid fa-trash-can"></i>
        </button>
      </td>
    </tr>
  `).join('');
}

function addNewMemberFromModal() {
  const nameInput = document.getElementById('newMemberNameInput');
  const phoneInput = document.getElementById('newMemberPhoneInput');
  const name = nameInput ? nameInput.value.trim() : '';
  const phone = phoneInput ? phoneInput.value.trim() : '';

  if (!name) {
    showToast('봉사위원 성함을 입력해 주세요.');
    return;
  }

  const newId = membersData.length > 0 ? Math.max(...membersData.map(m => m.id)) + 1 : 1;
  membersData.push({ id: newId, name, phone });
  safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));

  if (nameInput) nameInput.value = '';
  if (phoneInput) phoneInput.value = '';

  renderMembersManagerTable();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof syncMembersToGas === 'function') syncMembersToGas(membersData);
  showToast(`✓ [${name}] 위원이 등록되었습니다.`);
}

function deleteMember(memberId) {
  const target = membersData.find(m => m.id === memberId);
  const name = target ? target.name : '';
  membersData = membersData.filter(m => m.id !== memberId);
  safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));

  renderMembersManagerTable();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof syncMembersToGas === 'function') syncMembersToGas(membersData);
  showToast(`[${name}] 위원이 명부에서 삭제되었습니다.`);
}

// 5. 봉사 일정 배정 모달 및 순번 업데이트
function getScheduleMemberSelectOptions(selectedName) {
  let opts = `<option value="공석" ${(!selectedName || selectedName === '공석') ? 'selected' : ''}>공석</option>`;
  membersData.forEach(m => {
    const isSel = (m.name === selectedName);
    opts += `<option value="${m.name}" ${isSel ? 'selected' : ''}>${m.name}</option>`;
  });
  return opts;
}

function updateScheduleAssignment(weekNum, dayName, timeStr, roleIdx, selectedVal) {
  const cleanVal = (selectedVal === '공석') ? '' : selectedVal.trim();
  const sNorm = normalizeTimeStr(timeStr);
  const dayShort = dayName.slice(0, 1);

  let rMatch = rosterData.find(r => r.week === weekNum && r.day.startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);
  if (rMatch) {
    rMatch[`name${roleIdx}`] = cleanVal;
    if (roleIdx === 1) rMatch.name1 = cleanVal;
    if (roleIdx === 2) rMatch.name2 = cleanVal;
  } else {
    const newId = rosterData.length > 0 ? Math.max(...rosterData.map(r => r.id)) + 1 : 1;
    rMatch = {
      id: newId,
      week: weekNum,
      day: dayName,
      time: sNorm
    };
    rMatch[`name${roleIdx}`] = cleanVal;
    if (roleIdx === 1) rMatch.name1 = cleanVal;
    if (roleIdx === 2) rMatch.name2 = cleanVal;
    rosterData.push(rMatch);
  }

  safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof renderMyTab === 'function') renderMyTab();
  if (typeof syncRosterToGas === 'function') syncRosterToGas(rosterData);
  showToast(`✓ ${weekNum}주차 ${dayName} ${sNorm} 봉사위원 ${roleIdx}이(가) ${cleanVal || '공석'}(으)로 저장되었습니다.`);
}

function openScheduleAssignmentModal() {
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

  const opDays = (operatingDays && operatingDays.length > 0) ? operatingDays : ['월', '화', '수', '목', '금'];
  const dayFullNameMap = { '월': '월요일', '화': '화요일', '수': '수요일', '목': '목요일', '금': '금요일', '토': '토요일', '일': '일요일' };
  const days = opDays.map(d => dayFullNameMap[d] || `${d}요일`);

  let rowsHtml = '';
  days.forEach(day => {
    timeSlots.forEach((slot, sIdx) => {
      const sNorm = normalizeTimeStr(slot.startTime);
      const rMatch = rosterData.find(r => r.week === scheduleAssignActiveWeek && r.day.startsWith(day.slice(0, 1)) && normalizeTimeStr(r.time) === sNorm);

      let dropCols = '';
      for (let r = 1; r <= cap; r++) {
        const currentWorker = (rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '') || '';
        const opts = getScheduleMemberSelectOptions(currentWorker);
        dropCols += `
          <td class="p-2">
            <select onchange="updateScheduleAssignment(${scheduleAssignActiveWeek}, '${day}', '${slot.startTime}', ${r}, this.value)" class="w-full p-2 text-xs border border-slate-200 rounded-lg bg-white text-slate-800 font-semibold focus:ring-2 focus:ring-indigo-500/20 focus:outline-none">
              ${opts}
            </select>
          </td>
        `;
      }

      rowsHtml += `
        <tr class="hover:bg-slate-50 transition-colors">
          ${sIdx === 0 ? `<td rowspan="${timeSlots.length}" class="p-2.5 text-center font-bold text-slate-700 bg-slate-50/50 border-r border-slate-100 align-middle">${day}</td>` : ''}
          <td class="p-2.5 font-medium text-slate-600">${slot.name} (${slot.startTime})</td>
          ${dropCols}
        </tr>
      `;
    });
  });

  tbody.innerHTML = rowsHtml;
}

// 6. 신학기 시트 데이터 초기화 모달
function openResetModal() {
  const inEl = document.getElementById('resetConfirmInput');
  if (inEl) inEl.value = '';
  openModal('resetModal');
}

function executeResetConfirmed() {
  const inEl = document.getElementById('resetConfirmInput');
  if (!inEl || inEl.value.trim() !== '초기화') {
    showToast('정확히 "초기화"라고 타이핑해 주세요.');
    return;
  }

  membersData = [];
  rosterData = [];
  overrideLog = {};
  attendanceLog = {};

  safeStorage.setItem('lib_cache_members', JSON.stringify([]));
  safeStorage.setItem('lib_cache_roster', JSON.stringify([]));
  safeStorage.setItem('lib_cache_overrides', JSON.stringify({}));
  safeStorage.setItem('lib_cache_attendance', JSON.stringify({}));

  closeModal('resetModal');
  if (typeof renderAllViews === 'function') renderAllViews();
  showToast('🌸 신학기 리셋 완료: 모든 명부와 순번, 활동 데이터가 초기화되었습니다.');

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'resetNewSemester', slotCapacity: slotCapacity })
    }).catch(() => {});
  }
}
