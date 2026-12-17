// =============================================================
// [관리자 뷰: 인증, 설정 아코디언, 시간대 빌더, 명부/일정 배정, 초기화]
// 의존성: js/state-utils.js(escapeHtml, getKoreaTodayStr 등), js/views-volunteer.js(_escJsAttr)
// =============================================================

let scheduleAssignActiveWeek = 1;

const TIME_SLOTS_DIRTY_KEY = 'lib_time_slots_dirty';
const TIME_SLOTS_DIRTY_TTL_MS = 10 * 60 * 1000;

// 시간대 정규화 시그니처 생성 (js/api-gas.js의 normalizedSlots 규칙과 동일)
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
  if (typeof gasApiUrl === 'undefined' || !gasApiUrl) return;
  const ts = Date.now();
  const sig = getTimeSlotsSignature(timeSlots);
  window._timeSlotsDirty = true;
  window._timeSlotsDirtyAt = ts;
  window._timeSlotsDirtySig = sig;
  try {
    safeStorage.setItem(TIME_SLOTS_DIRTY_KEY, JSON.stringify({ ts, sig }));
  } catch (e) {}
}

// 시간대 로컬 변경 보호 플래그 해제 (서버 일치 확인·연동 해제·전환 시 호출)
function clearTimeSlotsDirty() {
  window._timeSlotsDirty = false;
  window._timeSlotsDirtyAt = 0;
  window._timeSlotsDirtySig = '';
  try {
    safeStorage.removeItem(TIME_SLOTS_DIRTY_KEY);
  } catch (e) {}
}

// 폴링 수신 시 로컬 시간대 편집·미반영 변경 보호 여부 판별 (6-2단계 api-gas.js 연동)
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

// 현재 운영 설정·시간대를 구글 시트(시스템 설정 탭)로 즉시 전송
function postSystemConfigToGas() {
  if (typeof gasApiUrl === 'undefined' || !gasApiUrl) return Promise.resolve();
  return fetch(gasApiUrl, {
    method: 'POST',
    mode: 'no-cors',
    keepalive: true,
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

// 인라인 JS 문자열(onclick/onchange 등) 안전 이스케이프 헬퍼
function _escAdminAttr(val) {
  if (typeof _escJsAttr === 'function') return _escJsAttr(val);
  const jsEscaped = String(val == null ? '' : val)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
  return escapeHtml(jsEscaped);
}

// 1. 관리자 로그인/로그아웃 및 계정 관리
function handleAdminHeaderButtonClick() {
  const headerBtnText = document.getElementById('adminHeaderBtnText');
  if (isAdminLoggedIn) {
    isAdminLoggedIn = false;
    if (headerBtnText) headerBtnText.textContent = '관리자';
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
  const headerBtnText = document.getElementById('adminHeaderBtnText');
  const inputId = idInput ? idInput.value.trim() : '';
  const inputPw = pwInput ? pwInput.value.trim() : '';

  if (inputId === adminId && inputPw === adminPw) {
    isAdminLoggedIn = true;
    if (pwInput) pwInput.value = '';
    closeModal('adminLoginModal');
    if (headerBtnText) headerBtnText.textContent = '로그아웃';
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
    // 기기 로컬 시간 대신 한국 표준시(KST) 기준일 적용
    input.value = getKoreaTodayStr();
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
  markTimeSlotsDirty();

  const topOrg = document.getElementById('topBarOrgName');
  const covOrg = document.getElementById('coverOrgName');
  if (topOrg) topOrg.textContent = orgName;
  if (covOrg) covOrg.textContent = orgName;

  updateCycleCalibrationPreview();
  showToast(`도서관 기본 운영 설정이 저장되었습니다. (정원: ${slotCapacity}명, ${operatingDays.join(',')} 운영)`);
  if (typeof renderAllViews === 'function') renderAllViews();

  postSystemConfigToGas();
}

// 3. 운영 시간대 빌더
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
  activeEditingSlotId = slotId;
  renderTimeSlotsManager(true);
}

function cancelEditTimeSlot() {
  activeEditingSlotId = null;
  renderTimeSlotsManager(true);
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

  const target = (Array.isArray(timeSlots) ? timeSlots : []).find(s => s.id === slotId);
  if (target) {
    target.name = newName;
    target.startTime = newStart;
    target.endTime = newEnd;
  }

  activeEditingSlotId = null;
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  markTimeSlotsDirty();
  renderTimeSlotsManager(true);
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  postSystemConfigToGas();
  showToast(gasApiUrl ? `✓ '${newName}' 시간대가 수정되어 구글 시트에 반영 요청되었습니다.` : `✓ '${newName}' 시간대가 수정되었습니다.`);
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

  if (!Array.isArray(timeSlots)) timeSlots = [];
  timeSlots.push({ id: 't_' + Date.now(), name, startTime: start, endTime: end });
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  markTimeSlotsDirty();

  if (nameInput) nameInput.value = '';
  hideAddTimeSlotRow();
  renderTimeSlotsManager(true);
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  postSystemConfigToGas();
  showToast(gasApiUrl ? `'${name}' 시간대가 추가되어 구글 시트에 반영 요청되었습니다.` : `'${name}' 시간대가 추가되었습니다.`);
}

function deleteTimeSlot(slotId) {
  if (!Array.isArray(timeSlots) || timeSlots.length <= 1) {
    showToast('최소 1개 이상의 봉사 시간대가 유지되어야 합니다.');
    return;
  }
  if (activeEditingSlotId === slotId) {
    activeEditingSlotId = null;
  }
  timeSlots = timeSlots.filter(s => s.id !== slotId);
  safeStorage.setItem('lib_time_slots', JSON.stringify(timeSlots));
  markTimeSlotsDirty();
  renderTimeSlotsManager(true);
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
  postSystemConfigToGas();
  showToast(gasApiUrl ? '시간대가 삭제되어 구글 시트에 반영 요청되었습니다.' : '시간대가 삭제되었습니다.');
}

// 4. 봉사위원 명부 관리 모달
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

function addNewMemberFromModal() {
  const nameInput = document.getElementById('newMemberNameInput');
  const phoneInput = document.getElementById('newMemberPhoneInput');
  const name = nameInput ? nameInput.value.trim() : '';
  const phone = phoneInput ? phoneInput.value.trim() : '';

  if (!name) {
    showToast('봉사위원 성함을 입력해 주세요.');
    return;
  }

  if (!Array.isArray(membersData)) membersData = [];
  const newId = membersData.length > 0
    ? Math.max(0, ...membersData.map(m => Number(m.id) || 0)) + 1
    : 1;
  membersData.push({ id: newId, name, phone });
  safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));

  if (nameInput) nameInput.value = '';
  if (phoneInput) phoneInput.value = '';

  renderMembersManagerTable();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof syncMembersToGas === 'function') syncMembersToGas(membersData);
  showToast(`✓ [${name}] 위원이 등록되었습니다.`);
}

function deleteMember(memberId) {
  const members = Array.isArray(membersData) ? membersData : [];
  const target = members.find(m => String(m.id) === String(memberId));
  const name = target ? target.name : '';
  membersData = members.filter(m => String(m.id) !== String(memberId));
  safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));

  renderMembersManagerTable();
  if (typeof renderRosterTable === 'function') renderRosterTable();
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof syncMembersToGas === 'function') syncMembersToGas(membersData);
  showToast(`[${name}] 위원이 명부에서 삭제되었습니다.`);
}

// 5. 봉사 일정 배정 모달 및 순번 업데이트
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

function updateScheduleAssignment(weekNum, dayName, timeStr, roleIdx, selectedVal) {
  const cleanVal = (selectedVal === '공석') ? '' : String(selectedVal || '').trim();
  const sNorm = normalizeTimeStr(timeStr);
  const dayShort = String(dayName || '').slice(0, 1);

  if (!Array.isArray(rosterData)) rosterData = [];
  let rMatch = rosterData.find(r => r && r.week === weekNum && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);
  if (rMatch) {
    rMatch[`name${roleIdx}`] = cleanVal;
    if (roleIdx === 1) rMatch.name1 = cleanVal;
    if (roleIdx === 2) rMatch.name2 = cleanVal;
  } else {
    const newId = rosterData.length > 0
      ? Math.max(0, ...rosterData.map(r => Number(r && r.id) || 0)) + 1
      : 1;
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
      const rMatch = rosters.find(r => r && r.week === scheduleAssignActiveWeek && String(r.day || '').startsWith(day.slice(0, 1)) && normalizeTimeStr(r.time) === sNorm);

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

  // 대기 큐 및 SOS 메모리 가드까지 함께 비워 초기화 직후 이전 데이터 부활 방지
  safeStorage.removeItem('lib_pending_overrides');
  safeStorage.removeItem('lib_pending_attendance');
  window._sosMemoryGuard = {};
  window._sosCacheMemory = {};
  window._knownSubstitutes = {};
  window._latestServerOverrides = null;

  closeModal('resetModal');
  if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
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
