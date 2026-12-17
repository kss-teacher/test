// =============================================================
// [봉사위원 뷰 v2.0 - 4/4: 상세 순번표, 웰컴 게이트, 상단 배지 및 내 정보 탭]
// 분할 출처: js/views-volunteer.js (A안 4-1-4단계)
// 로드 순서: js/state-utils.js, js/views-today.js 이후에 로드되어야 함
// 의존성: js/state-utils.js(escapeHtml, safeStorage, showToast, openModal, closeModal),
//         js/views-today.js(_escJsAttr),
//         js/sos-engine.js(renderSosFloatingBanner - 런타임 호출),
//         js/views-admin.js(getScheduleMemberSelectOptions, updateScheduleAssignment - 관리자 런타임 호출),
//         js/app.js(renderAllViews - 런타임 호출)
// =============================================================

// -------------------------------------------------------------
// 1. 순번표·프로필 전용 내부 헬퍼
// -------------------------------------------------------------

// 현재 운영 주기(1주 / 2주 / 1달)에 따른 최대 주차 수 반환
function _getRosterWeekLimit() {
  return (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
}

// 인라인 JS 문자열(onclick/onchange 등) 안전 이스케이프 (views-today.js 공통 헬퍼 우선)
function _getSafeRosterJsAttr(val) {
  if (typeof _escJsAttr === 'function') return _escJsAttr(val);
  const jsEscaped = String(val == null ? '' : val)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
  return escapeHtml(jsEscaped);
}

// 현재 등록된 봉사위원 성함 조회 (저장소 우선, 메모리 폴백)
function _getActiveVolunteerName() {
  return String(
    safeStorage.getItem('lib_my_name') ||
    (typeof myVolunteerName !== 'undefined' ? myVolunteerName : '') ||
    ''
  ).trim();
}

// 순번 레코드에서 특정 역할 번호(1..N)의 봉사위원 이름 안전 추출
function _getRosterWorkerName(rec, roleIdx) {
  if (!rec || typeof rec !== 'object') return '';
  const raw = rec[`name${roleIdx}`] || (roleIdx === 1 ? rec.name1 : (roleIdx === 2 ? rec.name2 : '')) || '';
  return String(raw).trim();
}

// -------------------------------------------------------------
// 2. 상세 순번표 렌더러 및 동적 주차 필터 (1주 / 2주 / 4주)
// -------------------------------------------------------------
function renderRosterWeekFilterButtons() {
  const group = document.getElementById('rosterWeekFilterGroup');
  const weekLimit = _getRosterWeekLimit();
  const currentFilter = parseInt(typeof rosterFilterWeek !== 'undefined' ? rosterFilterWeek : 0, 10) || 0;

  // 운영 주기가 4주 -> 2주 등으로 축소됐을 때 필터 범위를 전체(0)로 자동 보정
  rosterFilterWeek = (currentFilter >= 1 && currentFilter <= weekLimit) ? currentFilter : 0;
  if (!group) return;

  const weeks = [0];
  for (let w = 1; w <= weekLimit; w++) weeks.push(w);

  group.innerHTML = weeks.map(w => {
    const isActive = (w === rosterFilterWeek);
    const label = (w === 0) ? '전체' : `${w}주차`;
    const cls = isActive
      ? 'px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-900 text-white whitespace-nowrap'
      : 'px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 whitespace-nowrap';
    return `<button type="button" onclick="filterRosterByWeek(${w})" id="rosterFilter-${w}" aria-pressed="${isActive ? 'true' : 'false'}" class="${cls}">${label}</button>`;
  }).join('');
}

function renderRosterTable() {
  renderRosterWeekFilterButtons();

  const tbody = document.getElementById('rosterTableBody');
  if (!tbody) return;

  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  try {
    const table = tbody.closest('table');
    const theadRow = table ? table.querySelector('thead tr') : null;

    if (theadRow) {
      let thHtml = `
        <th class="p-3 text-center w-16">주차</th>
        <th class="p-3 text-center w-16">요일</th>
        <th class="p-3 text-center w-24">시간</th>
      `;
      for (let r = 1; r <= cap; r++) {
        const roleLabel = (r === 1) ? '봉사위원 1' : (r === 2 ? '봉사위원 2' : `봉사위원 ${r}`);
        thHtml += `<th class="p-3 min-w-[86px]">${roleLabel}</th>`;
      }
      theadRow.innerHTML = thHtml;
    }

    const searchInput = document.getElementById('rosterSearchInput');
    const query = searchInput ? String(searchInput.value || '').trim().toLowerCase() : '';
    const myName = _getActiveVolunteerName();
    const rosters = Array.isArray(rosterData) ? rosterData : [];
    const activeWeek = parseInt(typeof rosterFilterWeek !== 'undefined' ? rosterFilterWeek : 0, 10) || 0;

    const filtered = rosters.filter(r => {
      if (!r || typeof r !== 'object') return false;
      const wNum = Number(r.week) || 1;
      if (activeWeek > 0 && wNum !== activeWeek) return false;
      if (query) {
        let namesStr = '';
        for (let i = 1; i <= cap; i++) {
          namesStr += ' ' + _getRosterWorkerName(r, i);
        }
        const searchTarget = `${wNum}주차 ${String(r.day || '')} ${String(r.time || '')} ${namesStr}`.toLowerCase();
        return searchTarget.includes(query);
      }
      return true;
    });

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="${3 + cap}" class="p-6 text-center text-slate-400">조건에 맞는 배정 데이터가 없습니다.</td></tr>`;
      return;
    }

    const canInlineEdit = !!(isAdminLoggedIn && typeof getScheduleMemberSelectOptions === 'function');

    tbody.innerHTML = filtered.map(r => {
      let colsHtml = '';
      const wNum = Number(r.week) || 1;
      const dayText = String(r.day || '');
      const timeText = String(r.time || '');
      const dayAttr = _getSafeRosterJsAttr(dayText);
      const timeAttr = _getSafeRosterJsAttr(timeText);

      for (let i = 1; i <= cap; i++) {
        const workerName = _getRosterWorkerName(r, i);
        const isMy = !!(myName && workerName === myName);

        if (canInlineEdit) {
          colsHtml += `
            <td class="p-2 min-w-[86px]">
              <select onchange="updateScheduleAssignment(${wNum}, '${dayAttr}', '${timeAttr}', ${i}, this.value)" class="w-full p-1.5 text-xs border border-slate-200 rounded-lg bg-white font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500/20">
                ${getScheduleMemberSelectOptions(workerName)}
              </select>
            </td>
          `;
        } else {
          colsHtml += `
            <td class="p-3 min-w-[86px]">
              <span class="font-bold ${isMy ? 'text-amber-700 bg-amber-100 px-2 py-0.5 rounded-md border border-amber-300' : 'text-slate-800'}">${escapeHtml(workerName || '공석')}</span>
            </td>
          `;
        }
      }

      return `
        <tr class="hover:bg-slate-50 transition-colors">
          <td class="p-3 text-center font-bold text-slate-600">${wNum}주차</td>
          <td class="p-3 text-center font-semibold text-slate-700">${escapeHtml(dayText)}</td>
          <td class="p-3 text-center font-mono font-medium text-slate-600">${escapeHtml(timeText)}</td>
          ${colsHtml}
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('renderRosterTable error:', err);
    tbody.innerHTML = `<tr><td colspan="${3 + cap}" class="p-6 text-center text-rose-600 font-bold">상세 순번표를 표시하는 중 오류가 발생했습니다. 페이지를 새로고침해 주세요.</td></tr>`;
  }
}

function filterRosterByWeek(weekNum) {
  const num = parseInt(weekNum, 10) || 0;
  const weekLimit = _getRosterWeekLimit();
  rosterFilterWeek = (num >= 1 && num <= weekLimit) ? num : 0;
  renderRosterTable();
}

// -------------------------------------------------------------
// 3. 웰컴 게이트(본인 확인) 및 상단 사용자 배지 제어
// -------------------------------------------------------------
function initGateModal(pushHistory = false) {
  try {
    const savedUser = String(safeStorage.getItem('lib_my_name') || '').trim();
    const firstSec = document.getElementById('gateFirstVisitorSec');
    const retSec = document.getElementById('gateReturningVisitorSec');
    const savedUserText = document.getElementById('gateSavedUserName');

    if (savedUser) {
      myVolunteerName = savedUser;
      updateUserBadgeUI();
      if (firstSec) firstSec.classList.add('hidden');
      if (retSec) retSec.classList.remove('hidden');
      if (savedUserText) savedUserText.textContent = savedUser;
    } else {
      myVolunteerName = '';
      updateUserBadgeUI();
      if (firstSec) firstSec.classList.remove('hidden');
      if (retSec) retSec.classList.add('hidden');
    }

    if (typeof openModal === 'function') {
      openModal('coverModal', !!pushHistory);
    }
  } catch (err) {
    console.error('initGateModal error:', err);
  }
}

function submitGateFirstRegistration() {
  try {
    const nameInput = document.getElementById('gateNameInput');
    const phoneInput = document.getElementById('gatePhoneLast4');
    const consentCheck = document.getElementById('gateConsentCheck');

    // 연속 공백 정규화 (일정 매칭 시 오타 방지)
    const name = nameInput ? String(nameInput.value || '').replace(/\s+/g, ' ').trim() : '';
    const phone = phoneInput ? String(phoneInput.value || '').trim() : '';

    if (!name) {
      showToast('성함을 입력해 주세요.');
      if (nameInput) nameInput.focus();
      return;
    }
    if (!/^\d{4}$/.test(phone)) {
      showToast('전화번호 끝 4자리를 정확히 입력해 주세요.');
      if (phoneInput) phoneInput.focus();
      return;
    }
    if (!consentCheck || !consentCheck.checked) {
      showToast('개인정보 수집 및 이용에 동의해 주세요.');
      return;
    }

    myVolunteerName = name;
    safeStorage.setItem('lib_my_name', name);
    safeStorage.setItem('lib_my_phone_last4', phone);

    updateUserBadgeUI();
    if (typeof closeModal === 'function') closeModal('coverModal');
    if (typeof renderAllViews === 'function') renderAllViews();
    if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
    showToast(`환영합니다, [${name}] 봉사위원님!`);
  } catch (err) {
    console.error('submitGateFirstRegistration error:', err);
    showToast('⚠️ 본인 확인 등록 중 오류가 발생했습니다. 다시 시도해 주세요.');
  }
}

function enterSystemFromGate() {
  try {
    if (typeof closeModal === 'function') closeModal('coverModal');
    if (typeof renderAllViews === 'function') renderAllViews();
    if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
  } catch (err) {
    console.error('enterSystemFromGate error:', err);
  }
}

function resetGateUser() {
  try {
    safeStorage.removeItem('lib_my_name');
    safeStorage.removeItem('lib_my_phone_last4');
    myVolunteerName = '';

    // 공용 기기에서 이전 사용자 입력값이 남지 않도록 등록 폼 초기화
    const nameInput = document.getElementById('gateNameInput');
    const phoneInput = document.getElementById('gatePhoneLast4');
    const consentCheck = document.getElementById('gateConsentCheck');
    if (nameInput) nameInput.value = '';
    if (phoneInput) phoneInput.value = '';
    if (consentCheck) consentCheck.checked = false;

    updateUserBadgeUI();
    if (typeof renderAllViews === 'function') renderAllViews();
    // 이전 위원의 SOS 배너 액션 버튼(요청취소/지원하기)을 즉시 새 상태로 갱신
    if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
    initGateModal(true);
  } catch (err) {
    console.error('resetGateUser error:', err);
    showToast('⚠️ 사용자 전환 처리 중 오류가 발생했습니다.');
  }
}

function updateUserBadgeUI() {
  const badge = document.getElementById('currentUserBadge');
  const nameText = document.getElementById('currentUserNameText');
  if (!badge) return;

  const myName = _getActiveVolunteerName();
  if (myName && nameText) {
    // 360px 모바일 헤더 밀림 방지를 위해 index.html과 동일하게 hidden sm:flex 정합성 유지
    badge.classList.remove('flex');
    badge.classList.add('hidden', 'sm:flex', 'items-center', 'max-w-[92px]', 'sm:max-w-[140px]', 'lg:max-w-[200px]', 'min-w-0', 'shrink-0');
    nameText.classList.add('truncate');
    nameText.textContent = `${myName} 위원님`;
    badge.title = `${myName} 위원님 (클릭하여 사용자 전환)`;
  } else {
    badge.classList.remove('flex', 'sm:flex');
    badge.classList.add('hidden');
    badge.title = '본인 확인 및 사용자 전환';
    if (nameText) nameText.textContent = '본인인증';
  }
}

// -------------------------------------------------------------
// 4. [내 정보] 탭 렌더러
// -------------------------------------------------------------
function renderMyTab() {
  const nameEl = document.getElementById('myProfileName');
  const phoneEl = document.getElementById('myProfilePhone');
  const summaryEl = document.getElementById('myScheduleSummaryContainer');

  try {
    const myName = _getActiveVolunteerName();
    const myPhone = String(safeStorage.getItem('lib_my_phone_last4') || '').trim() || '****';

    if (nameEl) nameEl.textContent = myName ? `${myName} 위원님` : '미등록 위원';
    if (phoneEl) phoneEl.textContent = `연락처 뒷자리: ${myPhone}`;
    if (!summaryEl) return;

    if (!myName) {
      summaryEl.innerHTML = `<p class="text-slate-400">본인 인증 후 봉사 일정이 표시됩니다.</p>`;
      return;
    }

    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
    const rosters = Array.isArray(rosterData) ? rosterData : [];
    const myRosters = rosters.filter(r => {
      if (!r || typeof r !== 'object') return false;
      for (let i = 1; i <= cap; i++) {
        if (_getRosterWorkerName(r, i) === myName) return true;
      }
      return false;
    });

    if (myRosters.length === 0) {
      summaryEl.innerHTML = `<p class="text-slate-400">현재 정규 배정된 순번이 없습니다.</p>`;
      return;
    }

    summaryEl.innerHTML = myRosters.map(r => `
      <div class="flex items-center justify-between py-1 border-b border-slate-100 last:border-none gap-2">
        <span class="font-bold text-slate-800">${Number(r.week) || 1}주차 ${escapeHtml(String(r.day || ''))}</span>
        <span class="font-mono text-amber-700 font-semibold shrink-0">${escapeHtml(String(r.time || ''))}</span>
      </div>
    `).join('');
  } catch (err) {
    console.error('renderMyTab error:', err);
    if (summaryEl) {
      summaryEl.innerHTML = `<p class="text-rose-600 font-semibold">내 일정을 불러오는 중 오류가 발생했습니다.</p>`;
    }
  }
}
