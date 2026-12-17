// =============================================================
// [봉사위원 뷰 v2.0 - 3/4: 월별 캘린더, 날짜 이동 및 구글 시트 배정표/달력 탭 생성]
// 분할 출처: js/views-volunteer.js (A안 4-1-3단계)
// 로드 순서: js/state-utils.js, js/api-gas.js, js/sos-engine.js,
//            js/views-today.js 이후에 로드되어야 함
// 의존성: js/state-utils.js(escapeHtml, getKoreaTodayStr, formatDate, parseDate,
//                           checkDayStatusClient, calculateContinuousWeekCycle,
//                           normalizeTimeStr, showToast, openModal, safeStorage),
//         js/api-gas.js(postGasJson),
//         js/sos-engine.js(getMergedOverrides),
//         js/views-today.js(_escJsAttr, _isSubRequestOpenRec),
//         js/app.js(showTab - 런타임 클릭 호출)
// =============================================================

let isExportingMonthlySheet = false;

// -------------------------------------------------------------
// 1. 월별 캘린더 전용 내부 헬퍼
// -------------------------------------------------------------

// 현재 활성화된 구글 시트 웹 앱 URL 반환 (학교 전환·연동 해제 경합 비교용)
function _getActiveCalendarGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

// YYYY-MM-DD 형식 및 실제 달력 존재 여부 검증 (예: 2026-02-31 차단)
function _isValidCalendarDateStr(dateStr) {
  const clean = String(dateStr || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return false;
  if (typeof parseDate === 'function' && typeof formatDate === 'function') {
    const parsed = parseDate(clean);
    return !isNaN(parsed.getTime()) && formatDate(parsed) === clean;
  }
  return true;
}

// calendarYear / calendarMonth 전역 값 손상 방어 (KST 기준 연·월로 보정)
function _ensureValidCalendarYearMonth() {
  const y = parseInt(calendarYear, 10);
  const m = parseInt(calendarMonth, 10);
  if (isNaN(y) || y < 1970 || y > 2100 || isNaN(m) || m < 1 || m > 12) {
    const parts = getKoreaTodayStr().split('-');
    calendarYear = parseInt(parts[0], 10) || new Date().getFullYear();
    calendarMonth = parseInt(parts[1], 10) || (new Date().getMonth() + 1);
  } else {
    calendarYear = y;
    calendarMonth = m;
  }
  return { year: calendarYear, month: calendarMonth };
}

// 미확정 개인 대타 요청 상태 판별 (views-today.js 공통 헬퍼 우선 사용)
function _isCalendarSubRequestOpen(rec) {
  if (typeof _isSubRequestOpenRec === 'function') return _isSubRequestOpenRec(rec);
  if (!rec || typeof rec !== 'object' || rec.status === 'SOS_OPEN') return false;
  if (String(rec.substitute || '').trim()) return false;
  if (typeof isOpenRequestRec === 'function') return isOpenRequestRec(rec);
  return rec.status === 'REQUESTED';
}

// 주차·요일·시간대 일치 순번 레코드 조회 (문자열/숫자 주차 타입 차이 방어)
function _findCalendarRosterMatch(rosters, weekCycle, dayShort, timeNorm) {
  const targetWeek = Number(weekCycle);
  return rosters.find(r =>
    r &&
    Number(r.week) === targetWeek &&
    String(r.day || '').trim().startsWith(dayShort) &&
    normalizeTimeStr(r.time) === timeNorm
  );
}

// 슬롯 오버라이드 상태 및 표시 근무자 통합 해석 (캘린더 화면 ↔ 시트 내보내기 100% 일치)
function _resolveCalendarSlotState(rec, origName) {
  const cleanOrig = String(origName || '').trim();
  const isSos = !!(rec && rec.status === 'SOS_OPEN');
  const isReq = _isCalendarSubRequestOpen(rec);
  const isAcc = !!(rec && rec.status === 'ACCEPTED');

  const rawEff = isSos
    ? '공석'
    : (isAcc ? (rec.substitute || '공석') : (isReq ? (rec.requester || cleanOrig || '공석') : (cleanOrig || '공석')));
  const effName = String(rawEff || '').trim() || '공석';
  const rawReqName = String((rec && rec.requester) || cleanOrig || '').trim();
  const reqName = (rawReqName && rawReqName !== '공석') ? rawReqName : '대타';

  return { isSos, isReq, isAcc, effName, reqName };
}

// 시트 내보내기용 상세 배정표(scheduleRows) 및 달력형 격자(gridRows) 데이터 생성
function _buildCalendarExportRows(year, month, cap, safeOverrides, slots, rosters) {
  const lastDate = new Date(year, month, 0).getDate();
  const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const scheduleRows = [];
  const gridRows = [];
  let weekGrid = ['', '', '', '', '', '', ''];

  for (let d = 1; d <= lastDate; d++) {
    const curDate = new Date(year, month - 1, d);
    const dateStr = formatDate(curDate);
    const dow = curDate.getDay();
    const dayShort = dayNames[dow];
    const status = checkDayStatusClient(curDate, dateStr);

    if (status && status.isClosed) {
      const closedRow = [dateStr, `${dayShort}요일`, '-', '-'];
      for (let r = 1; r <= cap; r++) closedRow.push('-');
      closedRow.push(status.title);
      scheduleRows.push(closedRow);

      weekGrid[dow] = `${d}일\n(${status.title})`;
    } else {
      const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
      let cellText = `${d}일 [${weekCycle}주]\n`;

      slots.forEach(slot => {
        if (!slot) return;
        const sNorm = normalizeTimeStr(slot.startTime);
        const startDisplay = slot.startTime ? String(slot.startTime).trim() : sNorm;
        const slotLabel = slot.name ? `${startDisplay} (${slot.name})` : startDisplay;
        const shortTime = (sNorm || startDisplay).slice(0, 5);
        const rMatch = _findCalendarRosterMatch(rosters, weekCycle, dayShort, sNorm);

        const workerNames = [];
        const notes = [];
        const gridWorkers = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = safeOverrides[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const state = _resolveCalendarSlotState(rec, orig);

          workerNames.push(state.effName);

          if (state.isSos) {
            notes.push(`[위원${r} 긴급구인]`);
            gridWorkers.push('🚨대타구함');
          } else if (state.isReq) {
            notes.push(`[위원${r} 대타요청]`);
            gridWorkers.push(`🙋${state.reqName}(요청)`);
          } else {
            if (state.isAcc) {
              notes.push(state.effName === '공석' ? `[위원${r} 공석]` : `[위원${r} 대타] ${state.effName}`);
            }
            if (state.effName && state.effName !== '공석') {
              gridWorkers.push(state.effName);
            }
          }
        }

        scheduleRows.push([
          dateStr,
          `${dayShort}요일`,
          `${weekCycle}주차`,
          slotLabel,
          ...workerNames,
          notes.join(' / ')
        ]);

        if (gridWorkers.length > 0) {
          cellText += `${shortTime} ${gridWorkers.join('/')}\n`;
        }
      });

      weekGrid[dow] = cellText.trim();
    }

    if (dow === 6 || d === lastDate) {
      gridRows.push(weekGrid);
      weekGrid = ['', '', '', '', '', '', ''];
    }
  }

  return { scheduleRows, gridRows };
}

// -------------------------------------------------------------
// 2. 월별 캘린더 메인 렌더러
// -------------------------------------------------------------
function renderCalendar() {
  const container = document.getElementById('calendarGridContainer');
  const titleEl = document.getElementById('calendarMonthTitle');
  const btnText = document.getElementById('exportCalendarBtnText');
  const expBtn = document.getElementById('exportCalendarToGasBtn');
  if (!container) return;

  try {
    const { year, month } = _ensureValidCalendarYearMonth();

    if (titleEl) titleEl.textContent = `${year}년 ${month}월`;
    if (btnText) btnText.textContent = `📊 구글 시트에 ${month}월 배정표 탭 생성`;

    if (expBtn) {
      if (isAdminLoggedIn) expBtn.classList.remove('hidden');
      else expBtn.classList.add('hidden');
    }

    const firstDay = new Date(year, month - 1, 1).getDay();
    const lastDate = new Date(year, month, 0).getDate();
    const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
    const myName = String(safeStorage.getItem('lib_my_name') || myVolunteerName || '').trim();
    const todayKst = getKoreaTodayStr();
    const safeOverrides = (typeof getMergedOverrides === 'function')
      ? getMergedOverrides(false)
      : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
    const slots = Array.isArray(timeSlots) ? timeSlots : [];
    const rosters = Array.isArray(rosterData) ? rosterData : [];

    let cellsHtml = '';

    for (let i = 0; i < firstDay; i++) {
      cellsHtml += `<div class="bg-slate-50/40 min-h-[90px] p-1.5 border-b border-r border-slate-100"></div>`;
    }

    for (let d = 1; d <= lastDate; d++) {
      const curDate = new Date(year, month - 1, d);
      const dateStr = formatDate(curDate);
      const dateAttr = (typeof _escJsAttr === 'function') ? _escJsAttr(dateStr) : escapeHtml(dateStr);
      const dayOfWeek = curDate.getDay();
      const dayShort = dayNames[dayOfWeek];
      const status = checkDayStatusClient(curDate, dateStr);
      const isToday = (dateStr === todayKst);

      let chipsHtml = '';
      if (status && status.isClosed) {
        chipsHtml = `<div class="text-[10px] text-slate-400 font-medium py-1 px-1 bg-slate-50 rounded">${escapeHtml(status.title)}</div>`;
      } else {
        const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
        slots.forEach(slot => {
          if (!slot) return;
          const sNorm = normalizeTimeStr(slot.startTime);
          const rMatch = _findCalendarRosterMatch(rosters, weekCycle, dayShort, sNorm);
          const workers = [];
          let sosCount = 0;
          const reqWorkers = [];

          for (let r = 1; r <= cap; r++) {
            const k = `${dateStr}_${sNorm}_${r}`;
            const rec = safeOverrides[k];
            const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
            const state = _resolveCalendarSlotState(rec, orig);

            if (state.isSos) {
              sosCount += 1;
            } else if (state.isReq) {
              reqWorkers.push(state.reqName);
            } else if (state.effName && state.effName !== '공석') {
              workers.push(state.effName);
            }
          }

          if (workers.length > 0) {
            const hasMe = !!(myName && workers.includes(myName));
            const workersLabel = escapeHtml(workers.join('/'));
            chipsHtml += `
              <div class="text-[10px] font-bold py-0.5 px-1.5 rounded truncate ${hasMe ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-slate-100 text-slate-700'}" title="${workersLabel}">
                ${workersLabel}
              </div>
            `;
          }

          if (sosCount > 0) {
            chipsHtml += `
              <div class="text-[10px] font-extrabold py-0.5 px-1 rounded truncate bg-rose-100 text-rose-700 border border-rose-300" title="긴급 구인 ${sosCount}건">
                🚨 대타구함${sosCount > 1 ? `(${sosCount})` : ''}
              </div>
            `;
          }

          if (reqWorkers.length > 0) {
            const reqTitle = escapeHtml(reqWorkers.join(', '));
            chipsHtml += `
              <div class="text-[10px] font-extrabold py-0.5 px-1 rounded truncate bg-amber-50 text-rose-600 border border-rose-300" title="대타 요청: ${reqTitle}">
                🙋 대타요청${reqWorkers.length > 1 ? `(${reqWorkers.length})` : ''}
              </div>
            `;
          }
        });
      }

      cellsHtml += `
        <div onclick="selectCalendarDate('${dateAttr}')" class="min-h-[90px] p-1.5 border-b border-r border-slate-100 hover:bg-amber-50/30 transition-colors cursor-pointer flex flex-col justify-between">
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

    // 마지막 주 빈 칸을 채워 7열 격자 테두리 정렬 유지
    const trailingEmpty = (7 - ((firstDay + lastDate) % 7)) % 7;
    for (let i = 0; i < trailingEmpty; i++) {
      cellsHtml += `<div class="bg-slate-50/40 min-h-[90px] p-1.5 border-b border-r border-slate-100"></div>`;
    }

    container.innerHTML = cellsHtml;
  } catch (err) {
    console.error('renderCalendar error:', err);
    container.innerHTML = `
      <div class="col-span-7 p-8 text-center space-y-1.5">
        <p class="text-xs font-bold text-rose-600">월별 캘린더를 그리는 중 오류가 발생했습니다.</p>
        <p class="text-[11px] text-slate-500">페이지를 새로고침하거나 잠시 후 다시 확인해 주세요.</p>
      </div>
    `;
  }
}

// -------------------------------------------------------------
// 3. 캘린더 월 이동 및 일자 선택
// -------------------------------------------------------------

// 월 오프셋 이동 (다개월 점프도 안전 처리)
function changeCalendarMonth(offset) {
  _ensureValidCalendarYearMonth();
  const delta = parseInt(offset, 10) || 0;
  calendarMonth += delta;
  while (calendarMonth > 12) {
    calendarMonth -= 12;
    calendarYear += 1;
  }
  while (calendarMonth < 1) {
    calendarMonth += 12;
    calendarYear -= 1;
  }
  renderCalendar();
}

// 한국 표준시(KST) 기준 이번 달로 즉시 이동
function setCalendarToThisMonth() {
  const parts = getKoreaTodayStr().split('-');
  calendarYear = parseInt(parts[0], 10) || new Date().getFullYear();
  calendarMonth = parseInt(parts[1], 10) || (new Date().getMonth() + 1);
  renderCalendar();
}

// 달력 날짜 클릭 시 해당 일자의 [당일 현황] 탭으로 이동
function selectCalendarDate(dateStr) {
  const clean = String(dateStr || '').trim();
  if (!_isValidCalendarDateStr(clean)) {
    showToast('⚠️ 올바르지 않은 날짜 정보입니다.');
    return;
  }
  currentDateStr = clean;
  if (typeof showTab === 'function') showTab('today');
}

// -------------------------------------------------------------
// 4. 관리자용 월별 봉사배정표 및 달력 탭 구글 시트 생성 (v2.0 토큰 인증)
// -------------------------------------------------------------
function exportCurrentCalendarToGoogleSheet() {
  if (!isAdminLoggedIn) {
    showToast('⚠️ 관리자(사서교사)만 구글 시트에 배정표 탭을 생성할 수 있습니다.');
    if (typeof openModal === 'function') openModal('adminLoginModal');
    return;
  }

  const reqGasUrl = _getActiveCalendarGasUrl();
  if (!reqGasUrl) {
    showToast('먼저 [도서관 설정]에서 구글 시트를 연동해 주세요.');
    return;
  }
  if (isExportingMonthlySheet) return;
  if (typeof postGasJson !== 'function') {
    showToast('⚠️ 동기화 모듈이 준비되지 않았습니다. 페이지를 새로고침해 주세요.');
    return;
  }

  const expBtn = document.getElementById('exportCalendarToGasBtn');
  try {
    const { year, month } = _ensureValidCalendarYearMonth();
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
    const safeOverrides = (typeof getMergedOverrides === 'function')
      ? getMergedOverrides(false)
      : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
    const slots = Array.isArray(timeSlots) ? timeSlots : [];
    const rosters = Array.isArray(rosterData) ? rosterData : [];
    const ymLabel = `${year}-${String(month).padStart(2, '0')}`;

    const { scheduleRows, gridRows } = _buildCalendarExportRows(
      year,
      month,
      cap,
      safeOverrides,
      slots,
      rosters
    );

    isExportingMonthlySheet = true;
    if (expBtn) expBtn.disabled = true;
    showToast(`⏳ 구글 시트에 [${ymLabel}] 배정표 및 달력 탭을 생성 중입니다...`);

    // 관리자 전용 액션(createMonthlySheet): adminToken 자동 첨부 및 실제 JSON 응답 검증
    postGasJson(
      {
        action: 'createMonthlySheet',
        year: year,
        month: month,
        slotCapacity: cap,
        scheduleRows: scheduleRows,
        gridRows: gridRows
      },
      { url: reqGasUrl, includeAuth: true }
    ).then(res => {
      // 요청 도중 학교 전환·연동 해제가 발생했으면 이전 시트 지연 응답 폐기
      if (_getActiveCalendarGasUrl() !== reqGasUrl) return;

      if (res && res.ok) {
        showToast(`🎉 구글 시트에 [${ymLabel} 봉사배정표] 및 달력 탭이 생성되었습니다!`);
        return;
      }

      const errCode = res && res.data && res.data.code;
      const errMsg = String((res && res.data && res.data.message) || '');
      if (errCode === 'AUTH_REQUIRED') return;
      if (errCode === 'UNKNOWN_ACTION' || errMsg.indexOf('Unknown POST action') !== -1) {
        showToast('⚠️ 연결된 Apps Script가 구버전입니다. [STEP 02]의 v2.0 코드로 재배포해 주세요.');
        return;
      }
      showToast(`⚠️ 배정표 탭 생성 실패: ${errMsg || '네트워크 상태를 확인해 주세요.'}`);
    }).catch(err => {
      console.error('exportCurrentCalendarToGoogleSheet request error:', err);
      if (_getActiveCalendarGasUrl() !== reqGasUrl) return;
      showToast('⚠️ 배정표 탭 생성 요청 중 통신 오류가 발생했습니다.');
    }).finally(() => {
      isExportingMonthlySheet = false;
      if (expBtn) expBtn.disabled = false;
    });
  } catch (err) {
    console.error('exportCurrentCalendarToGoogleSheet error:', err);
    isExportingMonthlySheet = false;
    if (expBtn) expBtn.disabled = false;
    showToast('⚠️ 배정표 데이터를 준비하는 중 오류가 발생했습니다.');
  }
}
