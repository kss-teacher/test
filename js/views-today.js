// =============================================================
// [봉사위원 뷰 v2.0 - 1/4: 공통 뷰 헬퍼, 당일 현황 카드, 날짜 이동]
// 분할 출처: js/views-volunteer.js (A안 4-1-1단계)
// 로드 순서: js/views-attendance.js, js/views-calendar.js,
//            js/views-roster-profile.js 보다 반드시 먼저 로드되어야 함
// 의존성: js/state-utils.js(escapeHtml, getKoreaTodayStr 등),
//         js/sos-engine.js(getMergedOverrides, renderEmptySlotAction 등),
//         js/views-attendance.js(toggleAttendanceCheck - 런타임 클릭 호출)
// =============================================================

// -------------------------------------------------------------
// 1. 분할 뷰 공통 헬퍼 (views-calendar / views-roster-profile / sos / admin 공용)
// -------------------------------------------------------------

// 인라인 JS 문자열(onclick/onchange 등) 내 따옴표·역슬래시·개행 안전 이스케이프
function _escJsAttr(val) {
  const jsEscaped = String(val == null ? '' : val)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
  return escapeHtml(jsEscaped);
}

// 슬롯 출석 조회 (교체 전 다른 근무자의 O 기록 상속 및 타 슬롯 fallback 충돌 방지)
function _resolveSlotAttendance(slotKey, dateStr, timeNorm, workerName) {
  if (typeof attendanceLog !== 'object' || attendanceLog === null) return null;
  const slotAtt = attendanceLog[slotKey];
  if (slotAtt && (!slotAtt.name || slotAtt.name === workerName)) {
    return slotAtt;
  }
  const fallbackKey = (workerName && workerName !== '공석')
    ? `${dateStr}_${timeNorm}_${workerName}`
    : '';
  if (!fallbackKey) return null;
  const fbAtt = attendanceLog[fallbackKey];
  if (
    fbAtt &&
    (!fbAtt.slotKey || fbAtt.slotKey === slotKey) &&
    (!fbAtt.name || fbAtt.name === workerName)
  ) {
    return fbAtt;
  }
  return null;
}

// 미확정 개인 대타 요청 상태 판별 (SOS_OPEN 및 이미 substitute가 채워진 레코드 제외)
function _isSubRequestOpenRec(rec) {
  if (!rec || typeof rec !== 'object' || rec.status === 'SOS_OPEN') return false;
  if (String(rec.substitute || '').trim()) return false;
  if (typeof isOpenRequestRec === 'function') return isOpenRequestRec(rec);
  return rec.status === 'REQUESTED';
}

// -------------------------------------------------------------
// 2. 당일 현황 카드 내부 HTML 빌더
// -------------------------------------------------------------

// 출석 상태 배지 / 출석 체크 버튼 HTML 생성
function _buildTodayAttendanceHtml(w, isTodayKst, todayKst, keyAttr, effAttr) {
  if (w.isEmpty || w.isSos) {
    return `<span class="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-400 border border-slate-200 shrink-0">${w.isSos ? '모집중' : '공석'}</span>`;
  }
  if (isAdminLoggedIn) {
    return `
      <button type="button" onclick="toggleAttendanceCheck('${keyAttr}', '${effAttr}')" class="px-3 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center space-x-1.5 shrink-0 ${w.isAtt ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200'}">
        <i class="fa-solid ${w.isAtt ? 'fa-circle-check text-emerald-200' : 'fa-circle text-slate-400'} text-xs"></i>
        <span>${w.isAtt ? '출석확인 (O)' : '미출석 (X)'}</span>
      </button>`;
  }
  if (w.isAtt) {
    return `
      <button type="button" disabled class="px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 shrink-0 bg-emerald-600 text-white shadow-xs cursor-not-allowed opacity-95">
        <i class="fa-solid fa-circle-check text-emerald-200 text-xs"></i>
        <span>출석완료 (O)</span>
      </button>`;
  }
  if (!isTodayKst) {
    return `
      <button type="button" disabled title="당일(${escapeHtml(todayKst)})에만 출석 체크가 가능합니다." class="px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 shrink-0 bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-75">
        <i class="fa-solid fa-circle text-slate-300 text-xs"></i>
        <span>미출석 (X)</span>
      </button>`;
  }
  return `
    <button type="button" onclick="toggleAttendanceCheck('${keyAttr}', '${effAttr}')" class="px-3 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center space-x-1.5 shrink-0 bg-slate-100 hover:bg-amber-50 hover:border-amber-300 text-slate-700 border border-slate-200">
      <i class="fa-solid fa-circle text-slate-400 text-xs"></i>
      <span>미출석 (X)</span>
    </button>`;
}

// 카드 하단 액션 영역 HTML 생성 (관리자 직권 제어 / 봉사자 대타 요청·취소·지원)
function _buildTodayCardFooterHtml(w, myName, isPastDate, keyAttr, origAttr) {
  if (isAdminLoggedIn) {
    const members = Array.isArray(membersData) ? membersData : [];
    const memberOptionsHtml = members
      .filter(m => m && m.name)
      .map(m => {
        const mName = String(m.name);
        const last4 = m.phone ? String(m.phone).slice(-4) : '****';
        return `<option value="${escapeHtml(mName)}" ${mName === w.effName ? 'selected' : ''}>${escapeHtml(mName)} (${escapeHtml(last4)})</option>`;
      })
      .join('');

    const canRequestSos = !w.isEmpty && !w.isSos && !w.isReq;
    const canResetSwap = !!(w.rec && (w.isAcc || w.isReq || w.isSos));

    return `
      <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-1.5 flex-wrap">
        <div class="flex items-center space-x-1 flex-grow min-w-0">
          <select id="adminSwapSelect_${escapeHtml(w.key)}" class="flex-1 min-w-[104px] p-1.5 text-xs border border-slate-200 rounded-lg bg-white font-medium focus:ring-2 focus:ring-slate-900/20 focus:outline-none">
            <option value="">-- 위원 교체 --</option>
            <option value="공석">⬜ 공석</option>
            ${memberOptionsHtml}
          </select>
          <button type="button" onclick="applyAdminQuickSwap('${keyAttr}', '${origAttr}')" class="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[11px] font-bold transition-colors shrink-0 whitespace-nowrap">
            교체
          </button>
        </div>
        <div class="flex items-center space-x-1 shrink-0">
          ${canRequestSos ? `
            <button type="button" onclick="requestSlotSOS('${keyAttr}', '${origAttr}')" class="px-2 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap" title="이 자리를 긴급 구인으로 전환" aria-label="긴급 구인 전환">
              🚨 구인
            </button>
          ` : ''}
          ${canResetSwap ? `
            <button type="button" onclick="resetAdminSwap('${keyAttr}')" class="px-2 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap" title="원래 정규 배정으로 원상복구">
              ✕ 원복
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }

  // 일반 봉사위원 화면 하단 액션
  if (w.isSos) {
    return `
      <div class="pt-2 border-t border-rose-200/70 text-[11px] font-semibold text-rose-700">
        ${isPastDate
          ? '지난 긴급 구인 기록입니다.'
          : '긴급 구인 중인 자리입니다. 위 [✋ 긴급지원] 버튼으로 참여하실 수 있습니다.'}
      </div>
    `;
  }

  if (w.isReq) {
    const reqOwnerName = String((w.rec && w.rec.requester) || w.effName || w.origName || '').trim();
    const isReqMine = !!(myName && reqOwnerName && reqOwnerName === myName);
    const reqNameAttr = _escJsAttr(reqOwnerName || w.origName || '봉사위원');

    if (isReqMine) {
      return `
        <div class="pt-2 border-t border-rose-200/70 flex items-center justify-between gap-2">
          <span class="text-[11px] font-semibold text-rose-700">내 대타 요청이 동료에게 공유 중입니다.</span>
          <button type="button" onclick="cancelSubstituteRequest('${keyAttr}')" class="px-2.5 py-1.5 bg-white hover:bg-rose-100 text-rose-700 border border-rose-300 rounded-lg text-[11px] font-bold transition-colors shrink-0 whitespace-nowrap">
            요청 취소
          </button>
        </div>
      `;
    }

    if (isPastDate) {
      return `
        <div class="pt-2 border-t border-rose-200/70 text-[11px] font-semibold text-rose-600">
          지난 대타 요청 기록입니다.
        </div>
      `;
    }

    return `
      <div class="pt-2 border-t border-rose-200/70 flex items-center justify-between gap-2">
        <span class="text-[11px] font-semibold text-rose-700 truncate">동료 위원이 대타를 찾고 있습니다.</span>
        <button type="button" onclick="openSubAcceptModal('${keyAttr}', '${reqNameAttr}')" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-[11px] font-bold transition-colors shadow-2xs shrink-0 whitespace-nowrap">
          🤝 내가 대타 서기
        </button>
      </div>
    `;
  }

  // 본인 정규 배정 슬롯(미출석·미요청·미교체)만 [대타 요청] 버튼 노출
  // (이미 대타 수락 완료된 원 근무자/대타 참여자는 서버 CONFLICT 방지를 위해 제외)
  if (!w.isEmpty && w.isMy && !w.isAtt) {
    if (w.isAcc) {
      return `
        <div class="pt-2 border-t border-blue-200/70 text-[11px] font-semibold text-blue-700">
          대타 확정 슬롯입니다. (일정 변경은 사서교사에게 문의해 주세요.)
        </div>
      `;
    }

    if (isPastDate) {
      return `
        <div class="pt-2 border-t border-amber-200/70 text-[11px] text-slate-500 font-medium">
          지난 활동 일정입니다.
        </div>
      `;
    }

    return `
      <div class="pt-2 border-t border-amber-200/70 flex items-center justify-between gap-2">
        <span class="text-[11px] text-amber-800 font-medium">참석이 어려우신가요?</span>
        <button type="button" onclick="openSubReqModal('${keyAttr}', '${origAttr}')" class="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold transition-colors shrink-0 whitespace-nowrap">
          🙋 대타 요청
        </button>
      </div>
    `;
  }

  return '';
}

// -------------------------------------------------------------
// 3. 당일 현황 메인 렌더러
// -------------------------------------------------------------
function renderTodaySlots() {
  const container = document.getElementById('todaySlotsContainer');
  const dateInput = document.getElementById('currentDateInput');
  const badgeEl = document.getElementById('todayStatusBadge');
  const textEl = document.getElementById('todayStatusText');
  if (!container) return;

  try {
    const todayKst = getKoreaTodayStr();
    if (!currentDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(currentDateStr)) {
      currentDateStr = todayKst;
    }
    if (dateInput) dateInput.value = currentDateStr;

    const curDate = parseDate(currentDateStr);
    const dayNames = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
    const dayName = dayNames[curDate.getDay()];
    const dayShort = dayName.slice(0, 1);
    const status = checkDayStatusClient(curDate, currentDateStr);

    if (status && status.isClosed) {
      if (textEl) textEl.textContent = `${status.title}`;
      if (badgeEl) badgeEl.className = 'text-xs font-bold px-3 py-1.5 rounded-xl bg-slate-100 text-slate-500 border border-slate-200 flex items-center space-x-1.5';
      container.innerHTML = `
        <div class="bg-white rounded-2xl border border-slate-200/80 p-8 text-center space-y-2 shadow-xs">
          <div class="w-12 h-12 mx-auto rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center text-xl">
            <i class="fa-solid fa-mug-hot"></i>
          </div>
          <h4 class="font-bold text-sm text-slate-800">${escapeHtml(currentDateStr)} (${escapeHtml(dayName)}) 도서관 휴관일</h4>
          <p class="text-xs text-slate-500">${escapeHtml(status.title)}로 인해 오늘의 도서관 봉사 일정이 없습니다.</p>
        </div>
      `;
      return;
    }

    const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
    if (textEl) textEl.textContent = `${weekCycle}주차 활동일 (${dayName})`;
    if (badgeEl) badgeEl.className = 'text-xs font-bold px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200/60 flex items-center space-x-1.5';

    const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
    const isTodayKst = (currentDateStr === todayKst);
    const isPastDate = (currentDateStr < todayKst);
    const safeOverrides = (typeof getMergedOverrides === 'function')
      ? getMergedOverrides(false)
      : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
    const slots = Array.isArray(timeSlots) ? timeSlots : [];
    const rosters = Array.isArray(rosterData) ? rosterData : [];

    let cardsHtml = '';

    if (isAdminLoggedIn) {
      cardsHtml += `
        <div class="p-3 bg-slate-900 text-white rounded-xl text-xs flex items-center justify-between shadow-xs gap-2 flex-wrap">
          <div class="flex items-center space-x-2">
            <span class="w-2 h-2 rounded-full bg-emerald-400 animate-ping"></span>
            <span class="font-bold">👑 사서 관리자 직권 모드 활성화됨 (슬롯당 정원: ${cap}명)</span>
          </div>
          <span class="text-[11px] text-slate-300">슬롯별 봉사위원을 즉시 변경하거나 원상복구할 수 있습니다.</span>
        </div>
      `;
    }

    if (slots.length === 0) {
      cardsHtml += `
        <div class="bg-white rounded-2xl border border-slate-200/80 p-8 text-center space-y-2 shadow-xs">
          <div class="w-12 h-12 mx-auto rounded-2xl bg-amber-50 text-amber-500 flex items-center justify-center text-xl">
            <i class="fa-regular fa-clock"></i>
          </div>
          <h4 class="font-bold text-sm text-slate-800">등록된 봉사 운영 시간대가 없습니다.</h4>
          <p class="text-xs text-slate-500">관리자 [도서관 설정] → [3. 기본 설정]에서 시간대를 추가해 주세요.</p>
        </div>
      `;
      container.innerHTML = cardsHtml;
      return;
    }

    let gridColsClass = 'grid-cols-1 md:grid-cols-2';
    if (cap === 1) gridColsClass = 'grid-cols-1';
    else if (cap >= 3) gridColsClass = 'grid-cols-1 md:grid-cols-3';

    slots.forEach(slot => {
      if (!slot) return;
      const sNorm = normalizeTimeStr(slot.startTime);
      const slotNameSafe = String(slot.name || '');
      const rMatch = rosters.find(
        r => r && Number(r.week) === Number(weekCycle) && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm
      );

      const roleIndices = Array.from({ length: cap }, (_, i) => i + 1);
      const allSlotWorkers = roleIndices.map(roleIdx => {
        const key = `${currentDateStr}_${sNorm}_${roleIdx}`;
        const rec = safeOverrides[key];
        const origName = (rMatch ? (rMatch[`name${roleIdx}`] || (roleIdx === 1 ? rMatch.name1 : (roleIdx === 2 ? rMatch.name2 : ''))) : '') || '공석';

        const isSos = !!(rec && rec.status === 'SOS_OPEN');
        const isReq = _isSubRequestOpenRec(rec);
        const isAcc = !!(rec && rec.status === 'ACCEPTED');
        const effName = isSos
          ? '공석'
          : (isAcc ? (rec.substitute || '공석') : (isReq ? (rec.requester || origName) : origName));

        const attRec = _resolveSlotAttendance(key, currentDateStr, sNorm, effName);
        const isAtt = !!(attRec && attRec.status === 'O' && !isSos);
        const isEmpty = (!effName || effName === '공석');
        const isMy = !!(myName && !isEmpty && !isSos && (effName === myName || (isReq && rec && rec.requester === myName)));

        return { roleIdx, key, rec, origName, isSos, isReq, isAcc, effName, isAtt, isMy, isEmpty };
      });

      // 일반 봉사위원 화면에서도 SOS_OPEN·대타 요청 슬롯은 반드시 노출
      const visibleWorkers = isAdminLoggedIn
        ? allSlotWorkers
        : allSlotWorkers.filter(w => !w.isEmpty || w.isSos || w.isReq);

      cardsHtml += `
        <div class="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
          <div class="bg-slate-50/70 border-b border-slate-100 px-4 sm:px-5 py-3 flex items-center justify-between gap-2">
            <div class="flex items-center space-x-2 min-w-0">
              <span class="w-6 h-6 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center text-xs font-bold shrink-0">${escapeHtml(slotNameSafe.slice(0, 2))}</span>
              <h4 class="font-bold text-xs sm:text-sm text-slate-800 truncate">${escapeHtml(slotNameSafe)} (${escapeHtml(slot.startTime)} ~ ${escapeHtml(slot.endTime)})</h4>
            </div>
            <span class="text-[11px] font-semibold text-slate-400 shrink-0">${cap}인 봉사 슬롯</span>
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
                  if (w.isSos) {
                    cardStyle = 'border-2 border-rose-500 bg-rose-50/90 ring-2 ring-rose-300 rounded-xl p-3.5 shadow-sm flex flex-col justify-between space-y-3';
                  } else if (w.isReq) {
                    cardStyle = 'border-2 border-rose-500 bg-rose-50/90 ring-2 ring-rose-400 animate-pulse rounded-xl p-3.5 shadow-sm flex flex-col justify-between space-y-3';
                  } else if (w.isMy) {
                    cardStyle = 'border-2 border-amber-400 bg-amber-50/50 rounded-xl p-3.5 shadow-2xs flex flex-col justify-between space-y-3';
                  }

                  const roleLabel = (w.roleIdx === 1) ? '봉사위원 1' : (w.roleIdx === 2 ? '봉사위원 2' : `봉사위원 ${w.roleIdx}`);
                  const sosBtnHtml = ((w.isEmpty || w.isSos) && typeof renderEmptySlotAction === 'function')
                    ? renderEmptySlotAction(w.key)
                    : '';
                  const keyAttr = _escJsAttr(w.key);
                  const effAttr = _escJsAttr(w.effName);
                  const origAttr = _escJsAttr(w.origName);
                  const attendanceHtml = _buildTodayAttendanceHtml(w, isTodayKst, todayKst, keyAttr, effAttr);
                  const footerHtml = _buildTodayCardFooterHtml(w, myName, isPastDate, keyAttr, origAttr);

                  return `
                    <div class="${cardStyle}">
                      <div>
                        <div class="flex items-center justify-between mb-1.5 gap-1.5 flex-wrap">
                          <span class="text-[10px] font-bold px-2 py-0.5 rounded-md ${w.roleIdx === 1 ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' : 'bg-slate-100 text-slate-600 border border-slate-200'}">
                            ${roleLabel}
                          </span>

                          ${w.isSos ? `
                            <span class="flex items-center space-x-1 text-[10px] font-extrabold text-white bg-rose-600 px-2 py-0.5 rounded-md shadow-2xs">
                              <i class="fa-solid fa-triangle-exclamation"></i>
                              <span>긴급 구인중</span>
                            </span>
                          ` : ''}

                          ${w.isReq ? `
                            <span class="flex items-center space-x-1 text-[10px] font-extrabold text-rose-600 bg-rose-100 px-2 py-0.5 rounded-md border border-rose-300 animate-bounce">
                              <i class="fa-solid fa-triangle-exclamation"></i>
                              <span>대타 급구</span>
                            </span>
                          ` : ''}

                          ${w.isAcc && !w.isEmpty ? `
                            <span class="text-[10px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200">
                              대타 참여 (${escapeHtml(w.origName)} 대신)
                            </span>
                          ` : ''}

                          ${w.isAcc && w.isEmpty ? `
                            <span class="text-[10px] font-bold text-slate-600 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                              공석 처리
                            </span>
                          ` : ''}

                          ${!w.isSos && !w.isReq && !w.isAcc && w.isMy ? `
                            <span class="text-[10px] font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-md border border-amber-300">
                              나의 활동일
                            </span>
                          ` : ''}
                        </div>

                        <div class="flex items-center justify-between pt-1 gap-2">
                          <div class="min-w-0">
                            <div class="font-extrabold text-sm sm:text-base text-slate-900 tracking-tight flex items-center flex-wrap gap-1">
                              <span>${escapeHtml(w.effName || '공석')}</span>${sosBtnHtml}
                              ${w.isMy ? '<span class="text-[10px] text-amber-700 font-bold bg-amber-100 px-1.5 py-0.2 rounded">[나]</span>' : ''}
                            </div>
                            ${w.isSos && w.rec && w.rec.requester && w.rec.requester !== '공석' ? `<p class="text-[11px] text-rose-600 font-medium mt-0.5">긴급 구인 (${escapeHtml(w.rec.requester)}님 자리)</p>` : ''}
                            ${w.isReq && w.rec && w.rec.reason ? `<p class="text-[11px] text-rose-600 font-medium mt-0.5">사유: ${escapeHtml(w.rec.reason)}</p>` : ''}
                          </div>

                          ${attendanceHtml}
                        </div>
                      </div>

                      ${footerHtml}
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
  } catch (err) {
    console.error('renderTodaySlots error:', err);
    container.innerHTML = `
      <div class="bg-white rounded-2xl border border-rose-200 p-6 text-center space-y-1.5 shadow-xs">
        <p class="text-xs font-bold text-rose-600">당일 일정 화면을 그리는 중 오류가 발생했습니다.</p>
        <p class="text-[11px] text-slate-500">페이지를 새로고침하거나 잠시 후 다시 확인해 주세요.</p>
      </div>
    `;
  }
}

// -------------------------------------------------------------
// 4. 날짜 이동 제어 (한국 표준시 KST 기준)
// -------------------------------------------------------------

// 일수 오프셋으로 이전/다음 날짜 이동
function changeCurrentDate(offsetDays) {
  const offset = parseInt(offsetDays, 10) || 0;
  const baseStr = (currentDateStr && /^\d{4}-\d{2}-\d{2}$/.test(currentDateStr))
    ? currentDateStr
    : getKoreaTodayStr();
  const d = parseDate(baseStr);
  d.setDate(d.getDate() + offset);
  currentDateStr = formatDate(d);
  renderTodaySlots();
}

// 날짜 입력란(input[type="date"]) 직접 변경 검증 및 반영
function onDateInputChange(dateVal) {
  const clean = String(dateVal || '').trim();
  const fallback = currentDateStr || getKoreaTodayStr();
  const input = document.getElementById('currentDateInput');

  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    if (input) input.value = fallback;
    return;
  }

  const parsed = parseDate(clean);
  if (isNaN(parsed.getTime()) || formatDate(parsed) !== clean) {
    showToast('⚠️ 올바른 날짜를 선택해 주세요.');
    if (input) input.value = fallback;
    return;
  }

  currentDateStr = clean;
  renderTodaySlots();
}

// 한국 표준시(KST) 기준 오늘 날짜로 즉시 이동
function setTodayDate() {
  currentDateStr = getKoreaTodayStr();
  renderTodaySlots();
}
