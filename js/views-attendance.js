// =============================================================
// [봉사위원 뷰 v2.0 - 2/4: 출석체크 토글, JSON 응답 검증 및 대기 큐 보호]
// 분할 출처: js/views-volunteer.js (A안 4-1-2단계)
// 로드 순서: js/state-utils.js, js/api-gas.js, js/sos-engine.js,
//            js/views-today.js 이후에 로드되어야 함
// 의존성: js/state-utils.js(safeStorage, showToast, openModal, getKoreaTodayStr 등),
//         js/api-gas.js(postGasJson, fetchGasData),
//         js/sos-engine.js(getMergedOverrides),
//         js/views-today.js(_resolveSlotAttendance, renderTodaySlots)
// =============================================================

// -------------------------------------------------------------
// 1. 출석 처리 전용 내부 헬퍼
// -------------------------------------------------------------

// 현재 활성화된 구글 시트 웹 앱 URL 반환 (학교 전환·연동 해제 경합 비교용)
function _getActiveAttendanceGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

// YYYY-MM-DD 형식 및 실제 달력 존재 여부 검증 (예: 2026-02-31 차단)
function _isValidAttendanceDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  if (typeof parseDate === 'function' && typeof formatDate === 'function') {
    const parsed = parseDate(dateStr);
    return !isNaN(parsed.getTime()) && formatDate(parsed) === dateStr;
  }
  return true;
}

// 영구 거부(재시도 불필요) 서버 응답 판별 (네트워크 오류 및 LOCK_BUSY만 재시도 대상)
function _isPermanentVolunteerRejection(res) {
  if (!res || res.ok || res.networkError) return false;
  const code = res.data && res.data.code;
  return code !== 'LOCK_BUSY';
}

// 출석 대기 큐(lib_pending_attendance) 안전 파싱
function _readPendingAttendanceMap() {
  try {
    const parsed = JSON.parse(safeStorage.getItem('lib_pending_attendance') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed;
    }
  } catch (e) {}
  return {};
}

// 출석 대기 큐 안전 저장
function _writePendingAttendanceMap(pendingMap) {
  try {
    safeStorage.setItem('lib_pending_attendance', JSON.stringify(pendingMap || {}));
  } catch (e) {
    console.error('_writePendingAttendanceMap error:', e);
  }
}

// 동일 밀리초 연속 클릭 시 ts 충돌을 막기 위한 단조 증가 타임스탬프 생성
function _nextAttendanceTimestamp(prevPendingRec) {
  const now = Date.now();
  const prevTs = prevPendingRec ? Number(prevPendingRec.ts || 0) : 0;
  return (prevTs > 0 && now <= prevTs) ? (prevTs + 1) : now;
}

// 서버 영구 거부 시 낙관적 로컬 출석 기록을 이전 상태로 안전 롤백
function _applyAttendanceRollback(slotKey, fallbackKey, nowTs, prevSlotAtt, prevFbAtt, canTouchFb) {
  if (typeof attendanceLog !== 'object' || attendanceLog === null || Array.isArray(attendanceLog)) {
    return;
  }
  if (!attendanceLog[slotKey] || Number(attendanceLog[slotKey].ts || 0) !== nowTs) {
    return;
  }

  if (prevSlotAtt) attendanceLog[slotKey] = prevSlotAtt;
  else delete attendanceLog[slotKey];

  if (canTouchFb) {
    if (attendanceLog[fallbackKey] && Number(attendanceLog[fallbackKey].ts || 0) === nowTs) {
      if (prevFbAtt) attendanceLog[fallbackKey] = prevFbAtt;
      else delete attendanceLog[fallbackKey];
    }
  }

  safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
}

// -------------------------------------------------------------
// 2. 출석체크 토글 및 서버 동기화 (v2.0: no-cors 제거, JSON 검증, 큐 보호)
// -------------------------------------------------------------
function toggleAttendanceCheck(slotKey, workerName) {
  try {
    const cleanSlotKey = String(slotKey || '').trim();
    const cleanWorkerName = String(workerName == null ? '' : workerName).trim();

    if (!cleanWorkerName || cleanWorkerName === '공석') {
      showToast('⚠️ 공석 슬롯은 출석 체크할 수 없습니다.');
      return;
    }

    const parts = cleanSlotKey.split('_');
    const datePart = String(parts[0] || '').trim();
    const timePart = String(parts[1] || '').trim();
    const rolePart = String(parts[2] || '1').trim() || '1';

    if (!cleanSlotKey || !_isValidAttendanceDate(datePart) || !timePart) {
      showToast('⚠️ 올바르지 않은 봉사 슬롯 정보입니다.');
      return;
    }

    // 긴급 구인(SOS_OPEN) 공석 슬롯 출석 차단
    const safeOverrides = (typeof getMergedOverrides === 'function')
      ? getMergedOverrides(false)
      : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
    if (safeOverrides[cleanSlotKey] && safeOverrides[cleanSlotKey].status === 'SOS_OPEN') {
      showToast('⚠️ 긴급 구인 중인 공석 슬롯은 출석 체크할 수 없습니다.');
      if (typeof renderTodaySlots === 'function') renderTodaySlots();
      return;
    }

    const todayKst = getKoreaTodayStr();
    const fallbackKey = `${datePart}_${timePart}_${cleanWorkerName}`;
    const myName = String(safeStorage.getItem('lib_my_name') || myVolunteerName || '').trim();
    const wasAdmin = !!(typeof isAdminLoggedIn !== 'undefined' && isAdminLoggedIn);

    // 일반 봉사위원 권한 이중 방어 (당일 KST·본인 등록·본인 슬롯만 허용)
    if (!wasAdmin) {
      if (datePart !== todayKst) {
        showToast(`⛔ 출석 확인 불가: 당일(${todayKst}) 일정에만 출석을 확인할 수 있습니다.`);
        if (typeof renderTodaySlots === 'function') renderTodaySlots();
        return;
      }
      if (!myName) {
        showToast('⚠️ 먼저 본인 확인(성함 등록)을 진행해 주세요.');
        if (typeof openModal === 'function') openModal('coverModal');
        return;
      }
      if (cleanWorkerName !== myName) {
        showToast(`⛔ 출석 확인 불가: 본인([${myName}] 위원님)의 슬롯만 출석을 확인할 수 있습니다.`);
        return;
      }
    }

    // 전역 attendanceLog 손상 방어
    if (typeof attendanceLog !== 'object' || attendanceLog === null || Array.isArray(attendanceLog)) {
      attendanceLog = {};
    }

    const prevSlotAtt = attendanceLog[cleanSlotKey] ? Object.assign({}, attendanceLog[cleanSlotKey]) : null;
    const prevFbAtt = attendanceLog[fallbackKey] ? Object.assign({}, attendanceLog[fallbackKey]) : null;
    // 동일 시간대 타 슬롯의 이름 기반 fallback 키 덮어쓰기·삭제 방지
    const canTouchFb = !!(
      cleanWorkerName &&
      cleanWorkerName !== '공석' &&
      (!prevFbAtt || !prevFbAtt.slotKey || prevFbAtt.slotKey === cleanSlotKey)
    );

    const prevRec = (typeof _resolveSlotAttendance === 'function')
      ? _resolveSlotAttendance(cleanSlotKey, datePart, timePart, cleanWorkerName)
      : ((prevSlotAtt && (!prevSlotAtt.name || prevSlotAtt.name === cleanWorkerName)) ? prevSlotAtt : null);
    const isCurrentlyAtt = !!(prevRec && prevRec.status === 'O');

    // 일반 위원의 출석 완료(O -> X) 우회 취소 차단
    if (!wasAdmin && isCurrentlyAtt) {
      showToast('⛔ 이미 출석 완료(O)된 기록입니다. 취소는 관리자에게 문의해 주세요.');
      if (typeof renderTodaySlots === 'function') renderTodaySlots();
      return;
    }

    const newStatus = isCurrentlyAtt ? 'X' : 'O';
    const pendingMap = _readPendingAttendanceMap();
    const nowTs = _nextAttendanceTimestamp(pendingMap[cleanSlotKey]);
    const reqGasUrl = _getActiveAttendanceGasUrl();

    const recordObj = {
      slotKey: cleanSlotKey,
      date: datePart,
      time: timePart,
      roleIdx: rolePart,
      name: cleanWorkerName,
      status: newStatus,
      isAdmin: wasAdmin,
      ts: nowTs,
      updatedAtMs: nowTs,
      retryCount: 0,
      lastRetryAt: nowTs
    };

    // 낙관적 로컬 반영 (참조 공유 방지를 위해 사본 저장)
    attendanceLog[cleanSlotKey] = Object.assign({}, recordObj);
    if (canTouchFb) {
      attendanceLog[fallbackKey] = Object.assign({}, recordObj);
    }
    safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));

    // 시트 미연동 로컬 모드: 즉시 화면 갱신 및 안내
    if (!reqGasUrl) {
      if (typeof renderTodaySlots === 'function') renderTodaySlots();
      showToast(newStatus === 'O'
        ? `🟢 [${cleanWorkerName}] 위원님 출석이 확인되었습니다.`
        : `⚪ [${cleanWorkerName}] 위원님 출석이 취소되었습니다.`);
      return;
    }

    // 대기 큐 적재: 출석 'O'와 관리자 취소 'X' 모두 ts·isAdmin 포함 기록 (오프라인 유실 방지)
    pendingMap[cleanSlotKey] = Object.assign({}, recordObj);
    _writePendingAttendanceMap(pendingMap);

    if (typeof renderTodaySlots === 'function') renderTodaySlots();

    if (typeof postGasJson !== 'function') {
      showToast('⚠️ 동기화 모듈이 준비되지 않아 기기에 임시 저장되었습니다.');
      return;
    }

    // 서버 권한 판별은 adminToken으로만 수행하며 body.isAdmin은 전송하지 않음
    postGasJson(
      {
        action: 'saveAttendanceCheck',
        slotKey: cleanSlotKey,
        date: datePart,
        time: timePart,
        roleIdx: rolePart,
        name: cleanWorkerName,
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
      // 요청 도중 학교 전환·연동 해제가 발생했으면 이전 시트 지연 응답 폐기
      if (_getActiveAttendanceGasUrl() !== reqGasUrl) return;

      const latestPending = _readPendingAttendanceMap();
      const isLatestPending = !!(latestPending[cleanSlotKey] && Number(latestPending[cleanSlotKey].ts || 0) === nowTs);

      if (res && res.ok) {
        const serverUpdatedAtMs = Number((res.data && res.data.updatedAtMs) || nowTs);
        if (attendanceLog[cleanSlotKey] && Number(attendanceLog[cleanSlotKey].ts || 0) === nowTs) {
          const confirmedRec = Object.assign({}, recordObj, { updatedAtMs: serverUpdatedAtMs });
          attendanceLog[cleanSlotKey] = confirmedRec;
          if (canTouchFb && attendanceLog[fallbackKey] && Number(attendanceLog[fallbackKey].ts || 0) === nowTs) {
            attendanceLog[fallbackKey] = Object.assign({}, confirmedRec);
          }
          safeStorage.setItem('lib_cache_attendance', JSON.stringify(attendanceLog));
        }
        if (isLatestPending) {
          delete latestPending[cleanSlotKey];
          _writePendingAttendanceMap(latestPending);
        }
        showToast(newStatus === 'O'
          ? `🟢 [${cleanWorkerName}] 위원님 출석이 확인되었습니다.`
          : `⚪ [${cleanWorkerName}] 위원님 출석이 취소되었습니다.`);
        return;
      }

      // 영구 거부(날짜 제한, 권한 없음, 충돌, 공석 등) 시 큐 제거 및 이전 상태 롤백
      if (_isPermanentVolunteerRejection(res)) {
        if (isLatestPending) {
          delete latestPending[cleanSlotKey];
          _writePendingAttendanceMap(latestPending);
        }
        _applyAttendanceRollback(cleanSlotKey, fallbackKey, nowTs, prevSlotAtt, prevFbAtt, canTouchFb);

        const errCode = res && res.data && res.data.code;
        if (errCode !== 'AUTH_REQUIRED' || !wasAdmin) {
          showToast(`⚠️ ${(res && res.data && res.data.message) || '출석 처리에 실패했습니다.'}`);
        }
        if (typeof fetchGasData === 'function') fetchGasData(true);
        return;
      }

      // 네트워크 오류 또는 LOCK_BUSY: 대기 큐 유지 (다음 동기화 주기에서 자동 재시도)
      const retryCode = res && res.data && res.data.code;
      showToast(retryCode === 'LOCK_BUSY'
        ? '⚠️ 요청이 몰려 잠시 후 자동으로 출석이 반영됩니다.'
        : '⚠️ 통신 오류로 기기에 임시 저장되었습니다. 네트워크 복구 후 자동 반영됩니다.');
    }).catch(err => {
      console.error('toggleAttendanceCheck request error:', err);
      if (_getActiveAttendanceGasUrl() !== reqGasUrl) return;
      showToast('⚠️ 통신 오류로 기기에 임시 저장되었습니다. 네트워크 복구 후 자동 반영됩니다.');
    });
  } catch (err) {
    console.error('toggleAttendanceCheck error:', err);
    showToast('⚠️ 출석 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
  }
}
