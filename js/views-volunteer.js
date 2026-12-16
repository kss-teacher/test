// =============================================================
// [봉사위원 뷰: 당일 현황, 출석체크, 월별 캘린더, 순번표, 내 정보, 웰컴 게이트]
// =============================================================

// 1. 당일 현황 카드 렌더러 및 날짜 이동
function renderTodaySlots() {
  const container = document.getElementById('todaySlotsContainer');
  const dateInput = document.getElementById('currentDateInput');
  const badgeEl = document.getElementById('todayStatusBadge');
  const textEl = document.getElementById('todayStatusText');
  if (!container) return;

  if (!currentDateStr) currentDateStr = formatDate(new Date());
  if (dateInput) dateInput.value = currentDateStr;

  const curDate = parseDate(currentDateStr);
  const dayNames = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
  const dayName = dayNames[curDate.getDay()];
  const status = checkDayStatusClient(curDate, currentDateStr);

  if (status.isClosed) {
    if (textEl) textEl.textContent = `${status.title}`;
    if (badgeEl) badgeEl.className = 'text-xs font-bold px-3 py-1.5 rounded-xl bg-slate-100 text-slate-500 border border-slate-200 flex items-center space-x-1.5';
    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200/80 p-8 text-center space-y-2 shadow-xs">
        <div class="w-12 h-12 mx-auto rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center text-xl">
          <i class="fa-solid fa-mug-hot"></i>
        </div>
        <h4 class="font-bold text-sm text-slate-800">${currentDateStr} (${dayName}) 도서관 휴관일</h4>
        <p class="text-xs text-slate-500">${status.title}로 인해 오늘의 도서관 봉사 일정이 없습니다.</p>
      </div>
    `;
    return;
  }

  const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
  if (textEl) textEl.textContent = `${weekCycle}주차 활동일 (${dayName})`;
  if (badgeEl) badgeEl.className = 'text-xs font-bold px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200/60 flex items-center space-x-1.5';

  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';
  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const isTodayKst = (currentDateStr === getKoreaTodayStr());

  let cardsHtml = '';

  if (isAdminLoggedIn) {
    cardsHtml += `
      <div class="p-3 bg-slate-900 text-white rounded-xl text-xs flex items-center justify-between shadow-xs">
        <div class="flex items-center space-x-2">
          <span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
          <span class="font-bold">👑 사서 관리자 직권 모드 활성화됨 (슬롯당 정원: ${cap}명)</span>
        </div>
        <span class="text-[11px] text-slate-300">슬롯별 봉사위원을 즉시 변경하거나 원상복구할 수 있습니다.</span>
      </div>
    `;
  }

  timeSlots.forEach(slot => {
    const sNorm = normalizeTimeStr(slot.startTime);
    const rMatch = rosterData.find(r => r.week === weekCycle && r.day.startsWith(dayName.slice(0, 1)) && normalizeTimeStr(r.time) === sNorm);

    const roleIndices = Array.from({ length: cap }, (_, i) => i + 1);
    const allSlotWorkers = roleIndices.map(roleIdx => {
      const key = `${currentDateStr}_${sNorm}_${roleIdx}`;
      const rec = overrideLog[key];
      const origName = (rMatch ? (rMatch[`name${roleIdx}`] || (roleIdx === 1 ? rMatch.name1 : (roleIdx === 2 ? rMatch.name2 : ''))) : '') || '공석';

      const isReq = (rec && rec.status === 'REQUESTED');
      const isAcc = (rec && rec.status === 'ACCEPTED');
      const effName = isAcc ? rec.substitute : (isReq ? (rec.requester || origName) : origName);

      const attRec = attendanceLog[key] || (effName && effName !== '공석' ? attendanceLog[`${currentDateStr}_${sNorm}_${effName}`] : null);
      const isAtt = !!(attRec && attRec.status === 'O');
      const isMy = (myName && (effName === myName || (isReq && rec.requester === myName)));
      const isEmpty = (!effName || effName === '공석');

      return { roleIdx, key, rec, origName, isReq, isAcc, effName, isAtt, isMy, isEmpty };
    });

    const visibleWorkers = isAdminLoggedIn ? allSlotWorkers : allSlotWorkers.filter(w => !w.isEmpty);

    let gridColsClass = 'grid-cols-1 md:grid-cols-2';
    if (cap === 1) gridColsClass = 'grid-cols-1';
    else if (cap >= 3) gridColsClass = 'grid-cols-1 md:grid-cols-3';

    cardsHtml += `
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div class="bg-slate-50/70 border-b border-slate-100 px-4 sm:px-5 py-3 flex items-center justify-between">
          <div class="flex items-center space-x-2">
            <span class="w-6 h-6 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center text-xs font-bold">${slot.name.slice(0, 2)}</span>
            <h4 class="font-bold text-xs sm:text-sm text-slate-800">${slot.name} (${slot.startTime} ~ ${slot.endTime})</h4>
          </div>
          <span class="text-[11px] font-semibold text-slate-400">${cap}인 봉사 슬롯</span>
        </div>

        <div class="p-4 sm:p-5">
          ${visibleWorkers.length === 0 ? `
            <div class="p-4 rounded-xl bg-slate-50 border border-slate-100 text-center text-xs text-slate-400">
              배정된 활동 위원이 없습니다.
            </div>
          ` : `
            <div class="grid ${gridColsClass} gap-3.5">
              ${visibleWorkers.map(w => {
                let cardStyle = 'border border-slate-200 rounded-xl p-3.5 transition-all bg-white flex flex-col justify-between space-y-3';
                if (w.isReq) {
                  cardStyle = 'border-2 border-rose-500 bg-rose-50/90 ring-2 ring-rose-400 animate-pulse rounded-xl p-3.5 shadow-sm flex flex-col justify-between space-y-3';
                } else if (w.isMy) {
                  cardStyle = 'border-2 border-amber-400 bg-amber-50/50 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between space-y-3';
                }

                const roleLabel = (w.roleIdx === 1) ? '봉사위원 1' : (w.roleIdx === 2 ? '봉사위원 2' : `봉사위원 ${w.roleIdx}`);
                const sosBtnHtml = (typeof renderEmptySlotAction === 'function') ? renderEmptySlotAction(w.key) : '';

                return `
                  <div class="${cardStyle}">
                    <div>
                      <div class="flex items-center justify-between mb-1.5">
                        <span class="text-[10px] font-bold px-2 py-0.5 rounded-md ${w.roleIdx === 1 ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-slate-100 text-slate-600 border border-slate-200'}">
                          ${roleLabel}
                        </span>
                        
                        ${w.isReq ? `
                          <span class="flex items-center space-x-1 text-[10px] font-extrabold text-rose-600 bg-rose-100 px-2 py-0.5 rounded-md border border-rose-300 animate-bounce">
                            <i class="fa-solid fa-triangle-exclamation"></i>
                            <span>대타 급구</span>
                          </span>
                        ` : ''}

                        ${w.isAcc ? `
                          <span class="text-[10px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                            대타 참여 (${w.origName} 대신)
                          </span>
                        ` : ''}

                        ${!w.isReq && !w.isAcc && w.isMy ? `
                          <span class="text-[10px] font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md border border-amber-300">
                            나의 활동일
                          </span>
                        ` : ''}
                      </div>

                      <div class="flex items-center justify-between pt-1">
                        <div>
                          <div class="font-extrabold text-sm sm:text-base text-slate-900 tracking-tight flex items-center space-x-1.5">
                            <span>${w.effName || '공석'}</span>${sosBtnHtml}
                            ${w.isMy ? '<span class="text-[10px] text-amber-700 font-bold bg-amber-100 px-1.5 py-0.2 rounded">[나]</span>' : ''}
                          </div>
                          ${w.isReq && w.rec?.reason ? `<p class="text-[11px] text-rose-600 font-medium mt-0.5">사유: ${w.rec.reason}</p>` : ''}
                        </div>

                        ${isAdminLoggedIn
                          ? `<button type="button" onclick="toggleAttendanceCheck('${w.key}', '${w.effName}')" class="px-3 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center space-x-1.5 ${w.isAtt ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200'}">
                              <i class="fa-solid ${w.isAtt ? 'fa-circle-check text-emerald-200' : 'fa-circle text-slate-400'} text-xs"></i>
                              <span>${w.isAtt ? '출석확인 (O)' : '미출석 (X)'}</span>
                            </button>`
                          : (w.isAtt
                              ? `<button type="button" disabled class="px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 bg-emerald-600 text-white shadow-xs cursor-not-allowed opacity-95">
                                  <i class="fa-solid fa-circle-check text-emerald-200 text-xs"></i>
                                  <span>출석완료 (O)</span>
                                </button>`
                              : `<button type="button" onclick="toggleAttendanceCheck('${w.key}', '${w.effName}')" class="px-3 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center space-x-1.5 ${isTodayKst ? 'bg-slate-100 hover:bg-amber-50 hover:border-amber-300 text-slate-700 border border-slate-200' : 'bg-slate-100 text-slate-400 border border-slate-200'}">
                                  <i class="fa-solid fa-circle text-slate-400 text-xs"></i>
                                  <span>미출석 (X)</span>
                                </button>`
                            )
                        }
                      </div>
                    </div>

                    ${isAdminLoggedIn ? `
                      <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        <div class="flex items-center space-x-1 flex-grow">
                          <select id="adminSwapSelect_${w.key}" class="w-full p-1.5 text-xs border border-slate-200 rounded-lg bg-white font-medium focus:ring-2 focus:ring-slate-900/20 focus:outline-none">
                            <option value="">-- 위원 교체 --</option>
                            <option value="공석">⬜ 공석 </option>
                            ${membersData.map(m => `<option value="${m.name}" ${m.name === w.effName ? 'selected' : ''}>${m.name} (${m.phone ? m.phone.slice(-4) : '****'})</option>`).join('')}
                          </select>
                          <button type="button" onclick="applyAdminQuickSwap('${w.key}', '${w.origName}')" class="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold transition-all shrink-0">교체</button>
                        </div>
                        ${(w.isAcc || w.isReq) ? `
                          <button type="button" onclick="resetAdminSwap('${w.key}')" class="px-2 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg text-[11px] font-bold transition-colors shrink-0">✕ 원복</button>
                        ` : ''}
                      </div>
                    ` : `
                      <div class="pt-1 flex items-center justify-end space-x-2">
                        ${w.isReq ? `
                          ${(myName && myName === w.rec?.requester) ? `
                            <button type="button" onclick="cancelSubstituteRequest('${w.key}')" class="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-700 rounded-xl text-xs font-bold transition-colors">
                              ✕ 대타 요청 취소
                            </button>
                          ` : `
                            <button type="button" onclick="openSubAcceptModal('${w.key}', '${w.origName}')" class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center space-x-1 animate-bounce">
                              <i class="fa-solid fa-hand-holding-heart text-[11px]"></i>
                              <span>✋ 내가 대타 서기</span>
                            </button>
                          `}
                        ` : `
                          ${(myName && (w.effName === myName || w.origName === myName)) ? `
                            <button type="button" onclick="openSubReqModal('${w.key}', '${w.origName}')" class="px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold transition-colors flex items-center space-x-1">
                              <i class="fa-solid fa-bullhorn text-[11px]"></i>
                              <span>🚨 대타 요청</span>
                            </button>
                          ` : ''}
                        `}
                      </div>
                    `}
                  </div>
                `;
              }).join('')}
            </div>
          `}
        </div>
      </div>
    `;
  });

  container.innerHTML = cardsHtml;
}

function changeCurrentDate(offset) {
  const cur = parseDate(currentDateStr);
  cur.setDate(cur.getDate() + offset);
  currentDateStr = formatDate(cur);
  renderTodaySlots();
}

function onDateInputChange(val) {
  if (val) {
    currentDateStr = val;
    renderTodaySlots();
  }
}

function setTodayDate() {
  currentDateStr = formatDate(new Date());
  renderTodaySlots();
}

// 2. 출석체크 토글 및 보호 저장
function toggleAttendanceCheck(slotKey, workerName) {
  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';

  if (!isAdminLoggedIn) {
    if (!myName) {
      showToast('⚠️ 먼저 본인 확인(성함 등록)을 진행해 주세요.');
      openModal('coverModal');
      return;
    }
    if (workerName !== myName) {
      showToast(`⛔ 출석 확인 불가: 본인([${myName}] 위원님)의 슬롯만 출석을 확인할 수 있습니다.`);
      return;
    }
  }

  const parts = slotKey.split('_');
  const datePart = parts[0] || currentDateStr;
  const timePart = parts[1] || '';
  const rolePart = parts[2] || '1';
  const fallbackKey = `${datePart}_${timePart}_${workerName}`;

  const prevRec = attendanceLog[slotKey] || attendanceLog[fallbackKey];
  const isCurrentlyAtt = !!(prevRec && prevRec.status === 'O');
  const newStatus = isCurrentlyAtt ? 'X' : 'O';

  const recordObj = {
    slotKey: slotKey,
    date: datePart,
    time: timePart,
    roleIdx: rolePart,
    name: workerName,
    status: newStatus
  };

  attendanceLog[slotKey] = recordObj;
  if (workerName && workerName !== '공석') {
    attendanceLog[fallbackKey] = recordObj;
  }
  safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));

  try {
    const pendingMap = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
    if (newStatus === 'O') pendingMap[slotKey] = recordObj;
    else delete pendingMap[slotKey];
    safeStorage.setItem('lib_pending_attendance', JSON.stringify(pendingMap));
  } catch (e) {}

  renderTodaySlots();

  const toastMsg = (newStatus === 'O') ? `🟢 [${workerName}] 위원님 출석이 확인되었습니다.` : `⚪ [${workerName}] 위원님 출석이 취소되었습니다.`;
  showToast(toastMsg);

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'saveAttendanceCheck',
        slotKey: slotKey,
        date: datePart,
        time: timePart,
        roleIdx: rolePart,
        name: workerName,
        status: newStatus,
        isAdmin: isAdminLoggedIn
      })
    }).catch(() => {});
  }
}

// 3. 월별 캘린더 렌더러 및 시트 배정표 생성
function renderCalendar() {
  const container = document.getElementById('calendarGridContainer');
  const titleEl = document.getElementById('calendarMonthTitle');
  const btnText = document.getElementById('exportCalendarBtnText');
  const expBtn = document.getElementById('exportCalendarToGasBtn');
  if (!container) return;

  if (titleEl) titleEl.textContent = `${calendarYear}년 ${calendarMonth}월`;
  if (btnText) btnText.textContent = `📊 구글 시트에 ${calendarMonth}월 배정표 탭 생성`;

  if (expBtn) {
    if (isAdminLoggedIn) expBtn.classList.remove('hidden');
    else expBtn.classList.add('hidden');
  }

  const firstDay = new Date(calendarYear, calendarMonth - 1, 1).getDay();
  const lastDate = new Date(calendarYear, calendarMonth, 0).getDate();
  const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';

  let cellsHtml = '';

  for (let i = 0; i < firstDay; i++) {
    cellsHtml += `<div class="bg-slate-50/40 min-h-[90px] p-1.5 border-b border-r border-slate-100"></div>`;
  }

  for (let d = 1; d <= lastDate; d++) {
    const curDate = new Date(calendarYear, calendarMonth - 1, d);
    const dateStr = formatDate(curDate);
    const dayOfWeek = curDate.getDay();
    const dayShort = dayNames[dayOfWeek];
    const status = checkDayStatusClient(curDate, dateStr);
    const isToday = (dateStr === formatDate(new Date()));

    let chipsHtml = '';
    if (status.isClosed) {
      chipsHtml = `<div class="text-[10px] text-slate-400 font-medium py-1 px-1 bg-slate-50 rounded">${status.title}</div>`;
    } else {
      const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
      timeSlots.forEach(slot => {
        const sNorm = normalizeTimeStr(slot.startTime);
        const rMatch = rosterData.find(r => r.week === weekCycle && r.day.startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);
        const workers = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = overrideLog[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const eff = (rec && rec.status === 'ACCEPTED' && rec.substitute) ? rec.substitute : (rec?.requester || orig || '');
          if (eff && eff !== '공석') workers.push(eff);
        }

        if (workers.length > 0) {
          const hasMe = (myName && workers.includes(myName));
          chipsHtml += `
            <div class="text-[10px] font-bold py-0.5 px-1.5 rounded truncate ${hasMe ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-slate-100 text-slate-700'}">
              ${workers.join('/')}
            </div>
          `;
        }
      });
    }

    cellsHtml += `
      <div onclick="selectCalendarDate('${dateStr}')" class="min-h-[90px] p-1.5 border-b border-r border-slate-100 hover:bg-amber-50/30 transition-colors cursor-pointer flex flex-col justify-between">
        <div class="flex items-center justify-between">
          <span class="text-xs font-bold ${isToday ? 'w-5 h-5 rounded-full bg-amber-500 text-white flex items-center justify-center text-[10px]' : (dayOfWeek === 0 ? 'text-rose-600' : (dayOfWeek === 6 ? 'text-blue-600' : 'text-slate-700'))}">
            ${d}
          </span>
        </div>
        <div class="space-y-1 mt-1">
          ${chipsHtml}
        </div>
      </div>
    `;
  }

  container.innerHTML = cellsHtml;
}

function changeCalendarMonth(offset) {
  calendarMonth += offset;
  if (calendarMonth > 12) { calendarMonth = 1; calendarYear += 1; }
  else if (calendarMonth < 1) { calendarMonth = 12; calendarYear -= 1; }
  renderCalendar();
}

function setCalendarToThisMonth() {
  const now = new Date();
  calendarYear = now.getFullYear();
  calendarMonth = now.getMonth() + 1;
  renderCalendar();
}

function selectCalendarDate(dateStr) {
  currentDateStr = dateStr;
  showTab('today');
}

function exportCurrentCalendarToGoogleSheet() {
  if (!isAdminLoggedIn) {
    showToast('⚠️ 관리자(사서교사)만 구글 시트에 배정표 탭을 생성할 수 있습니다.');
    openModal('adminLoginModal');
    return;
  }

  if (!gasApiUrl) {
    showToast('먼저 [도서관 설정]에서 구글 시트를 연동해 주세요.');
    return;
  }

  const lastDate = new Date(calendarYear, calendarMonth, 0).getDate();
  const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const scheduleRows = [];

  for (let d = 1; d <= lastDate; d++) {
    const curDate = new Date(calendarYear, calendarMonth - 1, d);
    const dateStr = formatDate(curDate);
    const dayOfWeek = curDate.getDay();
    const dayName = dayNames[dayOfWeek];
    const status = checkDayStatusClient(curDate, dateStr);

    if (status.isClosed) {
      const closedRow = [dateStr, `${dayName}요일`, '-', '-'];
      for (let r = 1; r <= cap; r++) closedRow.push('-');
      closedRow.push(status.title);
      scheduleRows.push(closedRow);
    } else {
      const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
      timeSlots.forEach(slot => {
        const sNorm = normalizeTimeStr(slot.startTime);
        const rMatch = rosterData.find(r => r.week === weekCycle && r.day.startsWith(dayName) && normalizeTimeStr(r.time) === sNorm);
        const workerNames = [];
        const notes = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = overrideLog[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const eff = (rec && rec.status === 'ACCEPTED' && rec.substitute) ? rec.substitute : (rec?.requester || orig || '공석');
          workerNames.push(eff || '공석');

          if (rec && rec.status === 'ACCEPTED') notes.push(`[위원${r} 대타] ${rec.substitute}`);
          if (rec && rec.status === 'REQUESTED') notes.push(`[위원${r} 대타요청]`);
        }

        scheduleRows.push([
          dateStr,
          `${dayName}요일`,
          `${weekCycle}주차`,
          `${slot.startTime} (${slot.name})`,
          ...workerNames,
          notes.join(' / ')
        ]);
      });
    }
  }

  const gridRows = [];
  let weekGrid = ['', '', '', '', '', '', ''];

  for (let d = 1; d <= lastDate; d++) {
    const curDate = new Date(calendarYear, calendarMonth - 1, d);
    const dow = curDate.getDay();
    const dayShort = dayNames[dow];
    const dateStr = formatDate(curDate);
    const status = checkDayStatusClient(curDate, dateStr);

    if (status.isClosed) {
      weekGrid[dow] = `${d}일\n(${status.title})`;
    } else {
      const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
      let cellText = `${d}일 [${weekCycle}주]\n`;

      timeSlots.forEach(slot => {
        const sNorm = normalizeTimeStr(slot.startTime);
        const rMatch = rosterData.find(r => r.week === weekCycle && r.day.startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);
        const workers = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = overrideLog[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const eff = (rec && rec.status === 'ACCEPTED' && rec.substitute) ? rec.substitute : (rec?.requester || orig || '공석');
          if (eff && eff !== '공석') workers.push(eff);
        }

        if (workers.length > 0) {
          cellText += `${slot.startTime.slice(0, 5)} ${workers.join('/')}\n`;
        }
      });

      weekGrid[dow] = cellText.trim();
    }

    if (dow === 6 || d === lastDate) {
      gridRows.push(weekGrid);
      weekGrid = ['', '', '', '', '', '', ''];
    }
  }

  showToast(`⏳ 구글 시트에 [${calendarYear}-${String(calendarMonth).padStart(2, '0')}] 배정표 및 달력 탭 생성 요청 중...`);

  fetch(gasApiUrl, {
    method: 'POST',
    mode: 'no-cors',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      action: 'createMonthlySheet',
      year: calendarYear,
      month: calendarMonth,
      slotCapacity: cap,
      scheduleRows: scheduleRows,
      gridRows: gridRows
    })
  }).then(() => {
    showToast(`🎉 구글 시트에 [${calendarYear}-${String(calendarMonth).padStart(2, '0')} 봉사배정표] 및 달력 탭이 생성되었습니다!`);
  }).catch(() => {
    showToast('배정표 생성 통신 완료');
  });
}

// 4. 상세 순번표 렌더러 및 주차 필터
function renderRosterTable() {
  const tbody = document.getElementById('rosterTableBody');
  if (!tbody) return;

  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const thead = tbody.closest('table')?.querySelector('thead tr');

  if (thead) {
    let thHtml = `
      <th class="p-3 text-center w-16">주차</th>
      <th class="p-3 text-center w-16">요일</th>
      <th class="p-3 text-center w-24">시간</th>
    `;
    for (let r = 1; r <= cap; r++) {
      const roleLabel = (r === 1) ? '봉사위원 1' : (r === 2 ? '봉사위원 2' : `봉사위원 ${r}`);
      thHtml += `<th class="p-3 min-w-[86px]">${roleLabel}</th>`;
    }
    thead.innerHTML = thHtml;
  }

  const searchInput = document.getElementById('rosterSearchInput');
  const query = searchInput ? searchInput.value.trim().toLowerCase() : '';
  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';

  const filtered = rosterData.filter(r => {
    if (rosterFilterWeek > 0 && r.week !== rosterFilterWeek) return false;
    if (query) {
      let namesStr = '';
      for (let i = 1; i <= cap; i++) {
        namesStr += ' ' + (r[`name${i}`] || (i === 1 ? r.name1 : (i === 2 ? r.name2 : '')) || '');
      }
      const str = `${r.week}주차 ${r.day} ${r.time} ${namesStr}`.toLowerCase();
      return str.includes(query);
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${3 + cap}" class="p-6 text-center text-slate-400">조건에 맞는 배정 데이터가 없습니다.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(r => {
    let colsHtml = '';
    for (let i = 1; i <= cap; i++) {
      const workerName = r[`name${i}`] || (i === 1 ? r.name1 : (i === 2 ? r.name2 : '')) || '';
      const isMy = (myName && workerName === myName);

      if (isAdminLoggedIn && typeof getScheduleMemberSelectOptions === 'function') {
        colsHtml += `
          <td class="p-2 min-w-[86px]">
            <select onchange="updateScheduleAssignment(${r.week}, '${r.day}', '${r.time}', ${i}, this.value)" class="w-full p-1.5 text-xs border border-slate-200 rounded-lg bg-white font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500/20">
              ${getScheduleMemberSelectOptions(workerName)}
            </select>
          </td>
        `;
      } else {
        colsHtml += `
          <td class="p-3 min-w-[86px]">
            <span class="font-bold ${isMy ? 'text-amber-700 bg-amber-100 px-2 py-0.5 rounded-md border border-amber-300' : 'text-slate-800'}">${workerName || '공석'}</span>
          </td>
        `;
      }
    }

    return `
      <tr class="hover:bg-slate-50 transition-colors">
        <td class="p-3 text-center font-bold text-slate-600">${r.week}주차</td>
        <td class="p-3 text-center font-semibold text-slate-700">${r.day}</td>
        <td class="p-3 text-center font-mono font-medium text-slate-600">${r.time}</td>
        ${colsHtml}
      </tr>
    `;
  }).join('');
}

function filterRosterByWeek(weekNum) {
  rosterFilterWeek = weekNum;
  [0, 1, 2].forEach(w => {
    const btn = document.getElementById(`rosterFilter-${w}`);
    if (btn) {
      btn.className = (w === weekNum)
        ? 'px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-900 text-white'
        : 'px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200';
    }
  });
  renderRosterTable();
}

// 5. 웰컴 게이트 및 내 정보 탭 렌더러
function initGateModal() {
  const savedUser = safeStorage.getItem('lib_my_name');
  const firstSec = document.getElementById('gateFirstVisitorSec');
  const retSec = document.getElementById('gateReturningVisitorSec');
  const savedUserText = document.getElementById('gateSavedUserName');

  if (savedUser) {
    myVolunteerName = savedUser;
    updateUserBadgeUI();
    if (firstSec) firstSec.classList.add('hidden');
    if (retSec) retSec.classList.remove('hidden');
    if (savedUserText) savedUserText.textContent = savedUser;
    openModal('coverModal', false);
  } else {
    if (firstSec) firstSec.classList.remove('hidden');
    if (retSec) retSec.classList.add('hidden');
    openModal('coverModal', false);
  }
}

function submitGateFirstRegistration() {
  const nameInput = document.getElementById('gateNameInput');
  const phoneInput = document.getElementById('gatePhoneLast4');
  const consentCheck = document.getElementById('gateConsentCheck');

  const name = nameInput ? nameInput.value.trim() : '';
  const phone = phoneInput ? phoneInput.value.trim() : '';

  if (!name) { showToast('성함을 입력해 주세요.'); return; }
  if (!phone || phone.length < 4) { showToast('전화번호 끝 4자리를 정확히 입력해 주세요.'); return; }
  if (!consentCheck || !consentCheck.checked) { showToast('개인정보 수집 및 이용에 동의해 주세요.'); return; }

  myVolunteerName = name;
  safeStorage.setItem('lib_my_name', name);
  safeStorage.setItem('lib_my_phone_last4', phone);

  updateUserBadgeUI();
  closeModal('coverModal');
  if (typeof renderAllViews === 'function') renderAllViews();
  showToast(`환영합니다, [${name}] 봉사위원님!`);
}

function enterSystemFromGate() {
  closeModal('coverModal');
  if (typeof renderAllViews === 'function') renderAllViews();
}

function resetGateUser() {
  safeStorage.removeItem('lib_my_name');
  safeStorage.removeItem('lib_my_phone_last4');
  myVolunteerName = '';
  updateUserBadgeUI();
  initGateModal();
  openModal('coverModal');
}

function updateUserBadgeUI() {
  const badge = document.getElementById('currentUserBadge');
  const nameText = document.getElementById('currentUserNameText');
  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName;

  if (myName && badge && nameText) {
    badge.classList.remove('hidden');
    nameText.textContent = `${myName} 위원님`;
  } else if (badge) {
    badge.classList.add('hidden');
  }
}

function renderMyTab() {
  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';
  const myPhone = safeStorage.getItem('lib_my_phone_last4') || '****';
  const nameEl = document.getElementById('myProfileName');
  const phoneEl = document.getElementById('myProfilePhone');
  const summaryEl = document.getElementById('myScheduleSummaryContainer');

  if (nameEl) nameEl.textContent = myName ? `${myName} 위원님` : '미등록 위원';
  if (phoneEl) phoneEl.textContent = `연락처 뒷자리: ${myPhone}`;

  if (!summaryEl) return;
  if (!myName) {
    summaryEl.innerHTML = `<p class="text-slate-400">본인 인증 후 봉사 일정이 표시됩니다.</p>`;
    return;
  }

  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const myRosters = rosterData.filter(r => {
    for (let i = 1; i <= cap; i++) {
      const w = r[`name${i}`] || (i === 1 ? r.name1 : (i === 2 ? r.name2 : ''));
      if (w === myName) return true;
    }
    return false;
  });

  if (myRosters.length === 0) {
    summaryEl.innerHTML = `<p class="text-slate-400">현재 정규 배정된 순번이 없습니다.</p>`;
  } else {
    summaryEl.innerHTML = myRosters.map(r => `
      <div class="flex items-center justify-between py-1 border-b border-slate-100 last:border-none">
        <span class="font-bold text-slate-800">${r.week}주차 ${r.day}</span>
        <span class="font-mono text-amber-700 font-semibold">${r.time}</span>
      </div>
    `).join('');
  }
}
