// =============================================================
// [봉사위원 뷰 v2.0: 당일 현황, 출석체크(JSON 응답 검증·큐 보호), 월별 캘린더, 순번표, 내 정보, 웰컴 게이트]
// 의존성: js/state-utils.js(escapeHtml, getKoreaTodayStr 등),
//         js/api-gas.js(postGasJson, fetchGasData 등), js/sos-engine.js(선택)
// =============================================================

let isExportingMonthlySheet = false;

// 인라인 JS 문자열(onclick/onchange 등) 내 따옴표·특수문자 안전 이스케이프 헬퍼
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
  const fallbackKey = (workerName && workerName !== '공석') ? `${dateStr}_${timeNorm}_${workerName}` : '';
  if (!fallbackKey) return null;
  const fbAtt = attendanceLog[fallbackKey];
  if (fbAtt && (!fbAtt.slotKey || fbAtt.slotKey === slotKey) && (!fbAtt.name || fbAtt.name === workerName)) {
    return fbAtt;
  }
  return null;
}

// 미확정 개인 대타 요청 상태 판별 (substitute가 이미 채워진 레코드 제외)
function _isSubRequestOpenRec(rec) {
  if (!rec || typeof rec !== 'object' || rec.status === 'SOS_OPEN') return false;
  if (String(rec.substitute || '').trim()) return false;
  if (typeof isOpenRequestRec === 'function') return isOpenRequestRec(rec);
  return rec.status === 'REQUESTED';
}

// 영구 거부(재시도 불필요) 서버 응답 판별
function _isPermanentVolunteerRejection(res) {
  if (!res || res.ok || res.networkError) return false;
  const code = res.data && res.data.code;
  return code !== 'LOCK_BUSY';
}

// 출석 대기 큐 안전 파싱
function _readPendingAttendanceMap() {
  try {
    const parsed = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (e) {}
  return {};
}

// 1. 당일 현황 카드 렌더러 및 날짜 이동
function renderTodaySlots() {
  const container = document.getElementById('todaySlotsContainer');
  const dateInput = document.getElementById('currentDateInput');
  const badgeEl = document.getElementById('todayStatusBadge');
  const textEl = document.getElementById('todayStatusText');
  if (!container) return;

  const todayKst = getKoreaTodayStr();
  if (!currentDateStr) currentDateStr = todayKst;
  if (dateInput) dateInput.value = currentDateStr;

  const curDate = parseDate(currentDateStr);
  const dayNames = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
  const dayName = dayNames[curDate.getDay()];
  const dayShort = dayName.slice(0, 1);
  const status = checkDayStatusClient(curDate, currentDateStr);

  if (status.isClosed) {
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

  slots.forEach(slot => {
    const sNorm = normalizeTimeStr(slot.startTime);
    const slotNameSafe = String(slot.name || '');
    const rMatch = rosters.find(r => r && r.week === weekCycle && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);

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
      const isMy = !!(myName && !isEmpty && !isSos && (effName === myName || (isReq && rec.requester === myName)));

      return { roleIdx, key, rec, origName, isSos, isReq, isAcc, effName, isAtt, isMy, isEmpty };
    });

    // 일반 봉사위원 화면에서도 SOS_OPEN·대타 요청 슬롯은 반드시 노출
    const visibleWorkers = isAdminLoggedIn
      ? allSlotWorkers
      : allSlotWorkers.filter(w => !w.isEmpty || w.isSos || w.isReq);

    let gridColsClass = 'grid-cols-1 md:grid-cols-2';
    if (cap === 1) gridColsClass = 'grid-cols-1';
    else if (cap >= 3) gridColsClass = 'grid-cols-1 md:grid-cols-3';

    cardsHtml += `
      <div class="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div class="bg-slate-50/70 border-b border-slate-100 px-4 sm:px-5 py-3 flex items-center justify-between">
          <div class="flex items-center space-x-2">
            <span class="w-6 h-6 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center text-xs font-bold">${escapeHtml(slotNameSafe.slice(0, 2))}</span>
            <h4 class="font-bold text-xs sm:text-sm text-slate-800">${escapeHtml(slotNameSafe)} (${escapeHtml(slot.startTime)} ~ ${escapeHtml(slot.endTime)})</h4>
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

                let attendanceHtml = '';
                if (w.isEmpty || w.isSos) {
                  attendanceHtml = `<span class="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-400 border border-slate-200 shrink-0">${w.isSos ? '모집중' : '공석'}</span>`;
                } else if (isAdminLoggedIn) {
                  attendanceHtml = `
                    <button type="button" onclick="toggleAttendanceCheck('${keyAttr}', '${effAttr}')" class="px-3 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center space-x-1.5 shrink-0 ${w.isAtt ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs' : 'bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200'}">
                      <i class="fa-solid ${w.isAtt ? 'fa-circle-check text-emerald-200' : 'fa-circle text-slate-400'} text-xs"></i>
                      <span>${w.isAtt ? '출석확인 (O)' : '미출석 (X)'}</span>
                    </button>`;
                } else if (w.isAtt) {
                  attendanceHtml = `
                    <button type="button" disabled class="px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 shrink-0 bg-emerald-600 text-white shadow-xs cursor-not-allowed opacity-95">
                      <i class="fa-solid fa-circle-check text-emerald-200 text-xs"></i>
                      <span>출석완료 (O)</span>
                    </button>`;
                } else if (!isTodayKst) {
                  attendanceHtml = `
                    <button type="button" disabled title="당일(${escapeHtml(todayKst)})에만 출석 체크가 가능합니다." class="px-3 py-1.5 rounded-xl font-bold text-xs flex items-center space-x-1.5 shrink-0 bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-75">
                      <i class="fa-solid fa-circle text-slate-300 text-xs"></i>
                      <span>미출석 (X)</span>
                    </button>`;
                } else {
                  attendanceHtml = `
                    <button type="button" onclick="toggleAttendanceCheck('${keyAttr}', '${effAttr}')" class="px-3 py-1.5 rounded-xl font-bold text-xs transition-all flex items-center space-x-1.5 shrink-0 bg-slate-100 hover:bg-amber-50 hover:border-amber-300 text-slate-700 border border-slate-200">
                      <i class="fa-solid fa-circle text-slate-400 text-xs"></i>
                      <span>미출석 (X)</span>
                    </button>`;
                }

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

                    ${isAdminLoggedIn ? `
                      <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                        <div class="flex items-center space-x-1 flex-grow min-w-0">
                          <select id="adminSwapSelect_${escapeHtml(w.key)}" class="w-full p-1.5 text-xs border border-slate-200 rounded-lg bg-white font-medium focus:ring-2 focus:ring-slate-900/20 focus:outline-none">
                            <option value="">-- 위원 교체 --</option>
                            <option value="공석">⬜ 공석 </option>
                            ${(Array.isArray(membersData) ? membersData : []).map(m => `<option value="${escapeHtml(m.name)}" ${m.name === w.effName ? 'selected' : ''}>${escapeHtml(m.name)} (${escapeHtml(m.phone ? String(m.phone).slice(-4) : '****')})</option>`).join('')}
                          </select>
// 2. 출석체크 토글 및 보호 저장 (v2.0: no-cors 제거, JSON 응답 검증, ts/isAdmin 큐 보호)
function toggleAttendanceCheck(slotKey, workerName) {
  if (!workerName || workerName === '공석') {
    showToast('⚠️ 공석 슬롯은 출석 체크할 수 없습니다.');
    return;
  }

  const parts = String(slotKey || '').split('_');
  if (!slotKey || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0] || '')) {
    showToast('⚠️ 올바르지 않은 봉사 슬롯 정보입니다.');
    return;
  }

  const safeOverrides = (typeof getMergedOverrides === 'function')
    ? getMergedOverrides(false)
    : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
  if (safeOverrides[slotKey] && safeOverrides[slotKey].status === 'SOS_OPEN') {
    showToast('⚠️ 긴급 구인 중인 공석 슬롯은 출석 체크할 수 없습니다.');
    renderTodaySlots();
    return;
  }

  const todayKst = getKoreaTodayStr();
  const datePart = parts[0];
  const timePart = parts[1] || '';
  const rolePart = parts[2] || '1';
  const fallbackKey = `${datePart}_${timePart}_${workerName}`;

  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName || '';
  const wasAdmin = !!(typeof isAdminLoggedIn !== 'undefined' && isAdminLoggedIn);

  if (!wasAdmin) {
    if (datePart !== todayKst) {
      showToast(`⛔ 출석 확인 불가: 당일(${todayKst}) 일정에만 출석을 확인할 수 있습니다.`);
      renderTodaySlots();
      return;
    }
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

  const prevSlotAtt = attendanceLog[slotKey] ? Object.assign({}, attendanceLog[slotKey]) : null;
  const prevFbAtt = attendanceLog[fallbackKey] ? Object.assign({}, attendanceLog[fallbackKey]) : null;
  const canTouchFb = !!(workerName && workerName !== '공석' && (!prevFbAtt || !prevFbAtt.slotKey || prevFbAtt.slotKey === slotKey));
  const prevRec = _resolveSlotAttendance(slotKey, datePart, timePart, workerName);
  const isCurrentlyAtt = !!(prevRec && prevRec.status === 'O');

  if (!wasAdmin && isCurrentlyAtt) {
    showToast('⛔ 이미 출석 완료(O)된 기록입니다. 취소는 관리자에게 문의해 주세요.');
    renderTodaySlots();
    return;
  }

  const newStatus = isCurrentlyAtt ? 'X' : 'O';
  const nowTs = Date.now();
  const reqGasUrl = String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();

  const recordObj = {
    slotKey: slotKey,
    date: datePart,
    time: timePart,
    roleIdx: rolePart,
    name: workerName,
    status: newStatus,
    isAdmin: wasAdmin,
    ts: nowTs,
    updatedAtMs: nowTs,
    retryCount: 0,
    lastRetryAt: nowTs
  };

  attendanceLog[slotKey] = recordObj;
  if (canTouchFb) {
    attendanceLog[fallbackKey] = recordObj;
  }
  safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));

  // 시트 미연동 로컬 모드: 즉시 반영
  if (!reqGasUrl) {
    renderTodaySlots();
    showToast((newStatus === 'O')
      ? `🟢 [${workerName}] 위원님 출석이 확인되었습니다.`
      : `⚪ [${workerName}] 위원님 출석이 취소되었습니다.`);
    return;
  }

  // 대기 큐 저장: 출석 'O'와 관리자 취소 'X' 모두 ts·isAdmin 포함 기록 (오프라인 유실 방지)
  const pendingMap = _readPendingAttendanceMap();
  pendingMap[slotKey] = recordObj;
  safeStorage.setItem('lib_pending_attendance', JSON.stringify(pendingMap));

  renderTodaySlots();

  if (typeof postGasJson !== 'function') {
    showToast('⚠️ 동기화 모듈이 준비되지 않아 기기에 임시 저장되었습니다.');
    return;
  }

  postGasJson(
    {
      action: 'saveAttendanceCheck',
      slotKey: slotKey,
      date: datePart,
      time: timePart,
      roleIdx: rolePart,
      name: workerName,
      status: newStatus,
      _internalRetry: true
    },
    {
      url: reqGasUrl,
      includeAuth: true,
      keepalive: true,
      skipAuthExpiredHandler: !wasAdmin
    }
  ).then(res => {
    // 학교 전환·연동 해제 시 이전 시트 지연 응답 폐기
    if (String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim() !== reqGasUrl) return;

    const latestPending = _readPendingAttendanceMap();
    const isLatestPending = !!(latestPending[slotKey] && Number(latestPending[slotKey].ts || 0) === nowTs);

    if (res && res.ok) {
      const serverUpdatedAtMs = Number((res.data && res.data.updatedAtMs) || nowTs);
      if (attendanceLog[slotKey] && Number(attendanceLog[slotKey].ts || 0) === nowTs) {
        const confirmedRec = Object.assign({}, recordObj, { updatedAtMs: serverUpdatedAtMs });
        attendanceLog[slotKey] = confirmedRec;
        if (canTouchFb && attendanceLog[fallbackKey] && Number(attendanceLog[fallbackKey].ts || 0) === nowTs) {
          attendanceLog[fallbackKey] = confirmedRec;
        }
        safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));
      }
      if (isLatestPending) {
        delete latestPending[slotKey];
        safeStorage.setItem('lib_pending_attendance', JSON.stringify(latestPending));
      }
      showToast((newStatus === 'O')
        ? `🟢 [${workerName}] 위원님 출석이 확인되었습니다.`
        : `⚪ [${workerName}] 위원님 출석이 취소되었습니다.`);
      return;
    }

    // 영구 거부(날짜 제한, 권한 없음, 충돌, 공석 등) 시 무한 재전송 방지 및 로컬 롤백
    if (_isPermanentVolunteerRejection(res)) {
      if (isLatestPending) {
        delete latestPending[slotKey];
        safeStorage.setItem('lib_pending_attendance', JSON.stringify(latestPending));
      }
      if (attendanceLog[slotKey] && Number(attendanceLog[slotKey].ts || 0) === nowTs) {
        if (prevSlotAtt) attendanceLog[slotKey] = prevSlotAtt;
        else delete attendanceLog[slotKey];
        if (canTouchFb) {
          if (prevFbAtt) attendanceLog[fallbackKey] = prevFbAtt;
          else delete attendanceLog[fallbackKey];
        }
        safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));
        renderTodaySlots();
      }
      const errCode = res && res.data && res.data.code;
      if (errCode !== 'AUTH_REQUIRED' || !wasAdmin) {
        showToast(`⚠️ ${(res && res.data && res.data.message) || '출석 처리에 실패했습니다.'}`);
      }
      if (typeof fetchGasData === 'function') fetchGasData(true);
      return;
    }

    // 네트워크 오류 또는 LOCK_BUSY: 대기 큐 유지 (다음 폴링에서 자동 재시도)
    const retryCode = res && res.data && res.data.code;
    showToast(retryCode === 'LOCK_BUSY'
      ? '⚠️ 요청이 몰려 잠시 후 자동으로 출석이 반영됩니다.'
      : '⚠️ 통신 오류로 기기에 임시 저장되었습니다. 네트워크 복구 후 자동 반영됩니다.');
  });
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
    const curDate = new Date(calendarYear, calendarMonth - 1, d);
    const dateStr = formatDate(curDate);
    const dayOfWeek = curDate.getDay();
    const dayShort = dayNames[dayOfWeek];
    const status = checkDayStatusClient(curDate, dateStr);
    const isToday = (dateStr === todayKst);

    let chipsHtml = '';
    if (status.isClosed) {
      chipsHtml = `<div class="text-[10px] text-slate-400 font-medium py-1 px-1 bg-slate-50 rounded">${escapeHtml(status.title)}</div>`;
    } else {
      const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
      slots.forEach(slot => {
        const sNorm = normalizeTimeStr(slot.startTime);
        const rMatch = rosters.find(r => r && r.week === weekCycle && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);
        const workers = [];
        let sosCount = 0;
        const reqWorkers = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = safeOverrides[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const isSos = !!(rec && rec.status === 'SOS_OPEN');
          const isReq = _isSubRequestOpenRec(rec);
          const isAcc = !!(rec && rec.status === 'ACCEPTED');

          if (isSos) {
            sosCount += 1;
          } else if (isReq) {
            const rqName = String(rec.requester || orig || '').trim();
            reqWorkers.push(rqName && rqName !== '공석' ? rqName : '대타');
          } else {
            const eff = isAcc ? String(rec.substitute || '').trim() : String(orig || '').trim();
            if (eff && eff !== '공석') workers.push(eff);
          }
        }

        if (workers.length > 0) {
          const hasMe = (myName && workers.includes(myName));
          chipsHtml += `
            <div class="text-[10px] font-bold py-0.5 px-1.5 rounded truncate ${hasMe ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-slate-100 text-slate-700'}" title="${escapeHtml(workers.join('/'))}">
              ${escapeHtml(workers.join('/'))}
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
          const reqTitle = reqWorkers.join(', ');
          chipsHtml += `
            <div class="text-[10px] font-extrabold py-0.5 px-1 rounded truncate bg-amber-50 text-rose-600 border border-rose-300" title="대타 요청: ${escapeHtml(reqTitle)}">
              🙋 대타요청${reqWorkers.length > 1 ? `(${reqWorkers.length})` : ''}
            </div>
          `;
        }
      });
    }

    cellsHtml += `
      <div onclick="selectCalendarDate('${_escJsAttr(dateStr)}')" class="min-h-[90px] p-1.5 border-b border-r border-slate-100 hover:bg-amber-50/30 transition-colors cursor-pointer flex flex-col justify-between">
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
  const parts = getKoreaTodayStr().split('-');
  calendarYear = parseInt(parts[0], 10) || new Date().getFullYear();
  calendarMonth = parseInt(parts[1], 10) || (new Date().getMonth() + 1);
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

  const reqGasUrl = String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
  if (!reqGasUrl) {
    showToast('먼저 [도서관 설정]에서 구글 시트를 연동해 주세요.');
    return;
  }
  if (isExportingMonthlySheet) return;
  if (typeof postGasJson !== 'function') {
    showToast('⚠️ 동기화 모듈이 준비되지 않았습니다. 페이지를 새로고침해 주세요.');
    return;
  }

  const lastDate = new Date(calendarYear, calendarMonth, 0).getDate();
  const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
  const safeOverrides = (typeof getMergedOverrides === 'function')
    ? getMergedOverrides(false)
    : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
  const slots = Array.isArray(timeSlots) ? timeSlots : [];
  const rosters = Array.isArray(rosterData) ? rosterData : [];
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
      slots.forEach(slot => {
        const sNorm = normalizeTimeStr(slot.startTime);
        const rMatch = rosters.find(r => r && r.week === weekCycle && String(r.day || '').startsWith(dayName) && normalizeTimeStr(r.time) === sNorm);
        const workerNames = [];
        const notes = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = safeOverrides[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const isSos = !!(rec && rec.status === 'SOS_OPEN');
          const isReq = _isSubRequestOpenRec(rec);
          const isAcc = !!(rec && rec.status === 'ACCEPTED');
          const eff = isSos ? '공석' : (isAcc ? (rec.substitute || '공석') : (isReq ? (rec.requester || orig || '공석') : (orig || '공석')));
          workerNames.push(eff || '공석');

          if (isSos) notes.push(`[위원${r} 긴급구인]`);
          else if (isReq) notes.push(`[위원${r} 대타요청]`);
          else if (isAcc) notes.push(eff === '공석' ? `[위원${r} 공석]` : `[위원${r} 대타] ${rec.substitute}`);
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

      slots.forEach(slot => {
        const sNorm = normalizeTimeStr(slot.startTime);
        const rMatch = rosters.find(r => r && r.week === weekCycle && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm);
        const workers = [];

        for (let r = 1; r <= cap; r++) {
          const k = `${dateStr}_${sNorm}_${r}`;
          const rec = safeOverrides[k];
          const orig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
          const isSos = !!(rec && rec.status === 'SOS_OPEN');
          const isReq = _isSubRequestOpenRec(rec);
          const isAcc = !!(rec && rec.status === 'ACCEPTED');

          if (isSos) {
            workers.push('🚨대타구함');
          } else if (isReq) {
            const rqName = String(rec.requester || orig || '대타').trim();
            workers.push(`🙋${rqName}(요청)`);
          } else {
            const eff = isAcc ? String(rec.substitute || '').trim() : String(orig || '').trim();
            if (eff && eff !== '공석') workers.push(eff);
          }
        }

        if (workers.length > 0) {
          cellText += `${String(slot.startTime || '').slice(0, 5)} ${workers.join('/')}\n`;
        }
      });

      weekGrid[dow] = cellText.trim();
    }

    if (dow === 6 || d === lastDate) {
      gridRows.push(weekGrid);
      weekGrid = ['', '', '', '', '', '', ''];
    }
  }

  const expBtn = document.getElementById('exportCalendarToGasBtn');
  isExportingMonthlySheet = true;
  if (expBtn) expBtn.disabled = true;
  showToast(`⏳ 구글 시트에 [${calendarYear}-${String(calendarMonth).padStart(2, '0')}] 배정표 및 달력 탭을 생성 중입니다...`);

  // 관리자 전용 액션(createMonthlySheet): adminToken 자동 첨부 및 실제 JSON 응답 검증
  postGasJson(
    {
      action: 'createMonthlySheet',
      year: calendarYear,
      month: calendarMonth,
      slotCapacity: cap,
      scheduleRows: scheduleRows,
      gridRows: gridRows
    },
    { url: reqGasUrl, includeAuth: true }
  ).then(res => {
    if (String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim() !== reqGasUrl) return;

    if (res && res.ok) {
      showToast(`🎉 구글 시트에 [${calendarYear}-${String(calendarMonth).padStart(2, '0')} 봉사배정표] 및 달력 탭이 생성되었습니다!`);
      return;
    }

    const errCode = res && res.data && res.data.code;
    if (errCode === 'AUTH_REQUIRED') return;
    showToast(`⚠️ 배정표 탭 생성 실패: ${(res && res.data && res.data.message) || '네트워크 상태를 확인해 주세요.'}`);
  }).finally(() => {
    isExportingMonthlySheet = false;
    if (expBtn) expBtn.disabled = false;
  });
}

// 4. 상세 순번표 렌더러 및 동적 주차 필터 (1주 / 2주 / 4주)
function renderRosterWeekFilterButtons() {
  const group = document.getElementById('rosterWeekFilterGroup');
  const weekLimit = (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
  if (rosterFilterWeek > weekLimit) {
    rosterFilterWeek = 0;
  }
  if (!group) return;

  const weeks = [0];
  for (let w = 1; w <= weekLimit; w++) weeks.push(w);

  group.innerHTML = weeks.map(w => {
    const isActive = (w === rosterFilterWeek);
    const label = (w === 0) ? '전체' : `${w}주차`;
    const cls = isActive
      ? 'px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-900 text-white whitespace-nowrap'
      : 'px-3 py-1.5 text-xs font-bold rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200 whitespace-nowrap';
    return `<button type="button" onclick="filterRosterByWeek(${w})" id="rosterFilter-${w}" class="${cls}">${label}</button>`;
  }).join('');
}

function renderRosterTable() {
  renderRosterWeekFilterButtons();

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
  const rosters = Array.isArray(rosterData) ? rosterData : [];

  const filtered = rosters.filter(r => {
    if (!r) return false;
    if (rosterFilterWeek > 0 && Number(r.week) !== rosterFilterWeek) return false;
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
    const wNum = Number(r.week) || 1;
    const dayAttr = _escJsAttr(r.day);
    const timeAttr = _escJsAttr(r.time);

    for (let i = 1; i <= cap; i++) {
      const workerName = r[`name${i}`] || (i === 1 ? r.name1 : (i === 2 ? r.name2 : '')) || '';
      const isMy = (myName && workerName === myName);

      if (isAdminLoggedIn && typeof getScheduleMemberSelectOptions === 'function') {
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
        <td class="p-3 text-center font-semibold text-slate-700">${escapeHtml(r.day)}</td>
        <td class="p-3 text-center font-mono font-medium text-slate-600">${escapeHtml(r.time)}</td>
        ${colsHtml}
      </tr>
    `;
  }).join('');
}

function filterRosterByWeek(weekNum) {
  const num = parseInt(weekNum, 10) || 0;
  const weekLimit = (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
  rosterFilterWeek = (num >= 1 && num <= weekLimit) ? num : 0;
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
  if (!/^\d{4}$/.test(phone)) { showToast('전화번호 끝 4자리를 정확히 입력해 주세요.'); return; }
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
  if (typeof renderAllViews === 'function') renderAllViews();
  initGateModal();
  openModal('coverModal');
}

function updateUserBadgeUI() {
  const badge = document.getElementById('currentUserBadge');
  const nameText = document.getElementById('currentUserNameText');
  const myName = safeStorage.getItem('lib_my_name') || myVolunteerName;

  if (myName && badge && nameText) {
    // 360px 모바일 헤더 밀림 방지를 위해 index.html과 동일하게 hidden sm:flex 정합성 유지
    badge.classList.remove('flex');
    badge.classList.add('hidden', 'sm:flex', 'items-center', 'max-w-[140px]', 'lg:max-w-[200px]');
    nameText.classList.add('truncate');
    nameText.textContent = `${myName} 위원님`;
    badge.title = `${myName} 위원님 (클릭하여 사용자 전환)`;
  } else if (badge) {
    badge.classList.remove('flex', 'sm:flex');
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
  const rosters = Array.isArray(rosterData) ? rosterData : [];
  const myRosters = rosters.filter(r => {
    if (!r) return false;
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
        <span class="font-bold text-slate-800">${Number(r.week) || 1}주차 ${escapeHtml(r.day)}</span>
        <span class="font-mono text-amber-700 font-semibold">${escapeHtml(r.time)}</span>
      </div>
    `).join('');
  }
}
