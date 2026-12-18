// =============================================================
// [긴급 구인(SOS), 대타 요청/수락, 보호 큐 및 Fetch 인터셉터 엔진 v2.0]
// 2단계 전체 수정본 (생략 없음 · final_critical_audit.md 2번 반영)
// 의존성: js/state-utils.js(safeStorage, escapeHtml, getKoreaTodayStr, showToast, openModal, closeModal),
//         js/pwa-env.js(normalizeGasUrlKey),
//         js/api-gas-core.js(postGasJson, hasValidAdminToken, applySubstituteViaGas),
//         js/api-gas-sync.js(fetchGasData),
//         js/views-today.js(_escJsAttr, renderTodaySlots - 런타임 호출),
//         js/views-calendar.js(renderCalendar - 런타임 호출)
//
// [2단계 반영 사항]
// 1. ②번 해결: requestSlotSOS() 실행 시 기존 출석(O) 기록을 resetAttendanceForSlot()로
//    로컬·서버 모두 초기화하여 신규 긴급지원자 출석 CONFLICT 영구 차단 해소
// 2. 지난 날짜 방어: _isPastSlotDate() 추가로 지난 날짜의 SOS/대타 요청이 상단 배너에
//    남거나 비관리자 지원·요청·수락이 실행되는 현상 차단
// 3. 레거시 빈 이름 방어: resetAttendanceForSlot()에서 출석 이름이 비었거나 '공석'이면
//    서버 INVALID_INPUT 전송 생략 (로컬 정리 및 대기 큐 삭제는 정상 수행)
// 4. 권한·경합 보강: 관리자 등록 SOS_OPEN에서 일반 위원이 본인 이름을 이유로 취소 버튼을
//    보는 문제 차단, 롤백 시 후속 변경(ts 불일치) 덮어쓰기 방지, resetRec ts 기록 정합성 확보
// =============================================================

let isSosApplying = false;
let isSubRequesting = false;

const PENDING_OVERRIDE_TTL_MS = 10 * 60 * 1000;        // 미확인 변경 보호 큐 최대 보존 시간(10분)
const PENDING_CONFIRMED_GUARD_TTL_MS = 30 * 1000;      // 서버 확정 직후 지연 GET 역전 방지(30초, 재전송 없음)
const PENDING_OVERRIDE_RETRY_COOLDOWN_MS = 15 * 1000;  // 재전송 최소 간격(15초)
const PENDING_OVERRIDE_MAX_RETRIES = 5;                // 항목당 최대 재전송 횟수

window._sosMemoryGuard = window._sosMemoryGuard || {};
window._sosCacheMemory = window._sosCacheMemory || {};
window._knownSubstitutes = window._knownSubstitutes || {};
window._latestServerOverrides = window._latestServerOverrides || null;
window._pendingOverridesInFlight = window._pendingOverridesInFlight || {};

// -------------------------------------------------------------
// 1. 공통 헬퍼 및 로컬 보호 큐 유틸리티
// -------------------------------------------------------------
const checkIsAdmin = () => typeof isAdminLoggedIn !== 'undefined' && !!isAdminLoggedIn;

const getSafeItem = k => {
  try {
    return (typeof safeStorage !== 'undefined' && safeStorage ? safeStorage.getItem(k) : localStorage.getItem(k)) || '';
  } catch (e) {
    return '';
  }
};

const setSafeItem = (k, v) => {
  try {
    (typeof safeStorage !== 'undefined' && safeStorage ? safeStorage : localStorage).setItem(k, v);
  } catch (e) {}
};

const getCurrentVolunteerName = () => String(
  getSafeItem('lib_my_name') || (typeof myVolunteerName !== 'undefined' ? myVolunteerName : '') || ''
).trim();

// escapeHtml()은 js/state-utils.js 전역 헬퍼를 공통 사용 (중복 선언 금지)
function _escSosAttr(val) {
  if (typeof _escJsAttr === 'function') return _escJsAttr(val);
  const jsEscaped = String(val == null ? '' : val)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
  return escapeHtml(jsEscaped);
}

// 한국 표준시(KST) 오늘 날짜 문자열 반환 (YYYY-MM-DD)
function _getTodayKstStr() {
  if (typeof getKoreaTodayStr === 'function') {
    const kst = String(getKoreaTodayStr() || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(kst)) return kst;
  }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// 슬롯 키(YYYY-MM-DD_HH:mm_역할)에서 날짜 추출
function _extractSlotDateStr(slotKey) {
  const first = String(slotKey || '').split('_')[0] || '';
  return /^\d{4}-\d{2}-\d{2}$/.test(first) ? first : '';
}

// 지난 날짜 슬롯 여부 판별 (과거 날짜 배너 노출 및 지원/대타 요청 차단)
function _isPastSlotDate(slotKey) {
  const slotDate = _extractSlotDateStr(slotKey);
  if (!slotDate) return false;
  return slotDate < _getTodayKstStr();
}

// 동일 밀리초 연속 클릭 시 ts 충돌 방지를 위한 단조 증가 타임스탬프 생성
function _nextPendingOverrideTs(pendingMap, slotKey) {
  const now = Date.now();
  const prevTs = (pendingMap && pendingMap[slotKey]) ? Number(pendingMap[slotKey].ts || 0) : 0;
  return (prevTs > 0 && now <= prevTs) ? (prevTs + 1) : now;
}

// URL 비교용 정규화 (쿼리/해시/끝 슬래시 제거)
function _normalizeGasBaseUrl(url) {
  const withoutQuery = String(url || '').split('#')[0].split('?')[0].trim();
  if (typeof normalizeGasUrlKey === 'function') return normalizeGasUrlKey(withoutQuery);
  return withoutQuery.replace(/\/+$/, '');
}

function _getActiveGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

function _canSendAdminActions() {
  if (typeof hasValidAdminToken === 'function') {
    return hasValidAdminToken();
  }
  return checkIsAdmin();
}

function _isValidSlotKey(slotKey) {
  return !!slotKey && slotKey !== 'undefined' && String(slotKey).indexOf('_') !== -1;
}

function _isPermanentRejection(res) {
  if (!res || res.ok || res.networkError) return false;
  const code = res.data && res.data.code;
  return code !== 'LOCK_BUSY';
}

function _isUnknownPostAction(res) {
  return !!(
    res &&
    !res.ok &&
    res.data &&
    (res.data.code === 'UNKNOWN_ACTION' ||
      String(res.data.message || '').indexOf('Unknown POST action') !== -1)
  );
}

// js/api-gas-core.js의 중앙 JSON POST 레이어 호출 래퍼
function _postGasJsonSafe(payload, options = {}) {
  if (typeof postGasJson === 'function') {
    return postGasJson(payload, options);
  }
  return Promise.resolve({
    ok: false,
    networkError: false,
    data: { status: 'error', code: 'API_NOT_READY', message: '동기화 모듈이 아직 로드되지 않았습니다.' }
  });
}

function isOpenRequestRec(rec) {
  if (!rec || typeof rec !== 'object') return false;
  const st = String(rec.status || '').trim().toUpperCase();
  const sub = String(rec.substitute || '').trim();
  return !!st && !sub && !['ACCEPTED', 'RESET', 'CANCELLED', 'REJECTED', 'DONE', 'COMPLETED'].includes(st);
}

function getPendingOverrides() {
  let stored = {};
  try {
    const parsed = JSON.parse(getSafeItem('lib_pending_overrides') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
  } catch (e) {
    stored = {};
  }
  return Object.assign({}, stored, window._sosMemoryGuard);
}

function savePendingOverrides(map) {
  window._sosMemoryGuard = Object.assign({}, map || {});
  setSafeItem('lib_pending_overrides', JSON.stringify(window._sosMemoryGuard));
}

function _deletePendingIfMatchingTs(slotKey, sentTs) {
  if (!slotKey) return false;
  const latest = getPendingOverrides();
  if (latest[slotKey] && (sentTs == null || Number(latest[slotKey].ts || 0) === Number(sentTs))) {
    delete latest[slotKey];
    savePendingOverrides(latest);
    return true;
  }
  return false;
}

function getCachedOverrides() {
  let stored = {};
  try {
    const parsed = JSON.parse(getSafeItem('lib_cache_overrides') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed;
  } catch (e) {
    stored = {};
  }
  return Object.assign({}, stored, window._sosCacheMemory);
}

function persistOverrideCache(map) {
  window._sosCacheMemory = Object.assign({}, map || {});
  setSafeItem('lib_cache_overrides', JSON.stringify(window._sosCacheMemory));
}

function purgeOverrideFromLocalCache(k) {
  if (!k) return;
  if (window._sosCacheMemory) delete window._sosCacheMemory[k];
  try {
    const parsed = JSON.parse(getSafeItem('lib_cache_overrides') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed[k]) {
      delete parsed[k];
      setSafeItem('lib_cache_overrides', JSON.stringify(parsed));
    }
  } catch (e) {}
}

function setLocalRec(k, rec) {
  if (typeof overrideLog === 'object' && overrideLog !== null && !Array.isArray(overrideLog)) {
    if (rec) overrideLog[k] = Object.assign({}, rec);
    else delete overrideLog[k];
  }
}

// 서버 영구 거부 시 낙관적 변경 이전 상태로 안전 롤백 (후속 최신 변경이 있으면 덮어쓰기 차단)
function _restorePreviousLocalRec(slotKey, prevRec, sentTs) {
  const latest = getPendingOverrides();
  if (latest[slotKey] && sentTs != null && Number(latest[slotKey].ts || 0) !== Number(sentTs)) {
    return;
  }
  if (latest[slotKey]) {
    delete latest[slotKey];
    savePendingOverrides(latest);
  }
  if (prevRec) {
    setLocalRec(slotKey, prevRec);
    if (prevRec.substitute) window._knownSubstitutes[slotKey] = prevRec.substitute;
    else delete window._knownSubstitutes[slotKey];
  } else {
    setLocalRec(slotKey, null);
    delete window._knownSubstitutes[slotKey];
    purgeOverrideFromLocalCache(slotKey);
  }
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
}

function _applyConfirmedServerRec(slotKey, rec) {
  if (rec) {
    setLocalRec(slotKey, rec);
    if (window._latestServerOverrides && typeof window._latestServerOverrides === 'object') {
      window._latestServerOverrides[slotKey] = Object.assign({}, rec);
    }
    if (rec.substitute) window._knownSubstitutes[slotKey] = rec.substitute;
    else delete window._knownSubstitutes[slotKey];
  } else {
    setLocalRec(slotKey, null);
    if (window._latestServerOverrides && typeof window._latestServerOverrides === 'object') {
      delete window._latestServerOverrides[slotKey];
    }
    delete window._knownSubstitutes[slotKey];
    purgeOverrideFromLocalCache(slotKey);
  }
}

function applyMergedStateToOverrideLog(merged) {
  if (typeof overrideLog === 'object' && overrideLog !== null && !Array.isArray(overrideLog)) {
    Object.keys(overrideLog).forEach(k => { if (!merged[k]) delete overrideLog[k]; });
    Object.assign(overrideLog, merged);
  }
}

function refreshAllVolunteerViews() {
  if (typeof renderTodaySlots === 'function') renderTodaySlots();
  if (typeof renderCalendar === 'function') renderCalendar();
}

function scheduleUiSync() {
  setTimeout(() => {
    if (typeof renderSosFloatingBanner === 'function') renderSosFloatingBanner();
    refreshAllVolunteerViews();
  }, 50);
}

function hookRenderTodaySlots() {
  if (typeof renderTodaySlots === 'function' && !renderTodaySlots._ggumbitWrapped) {
    const orig = renderTodaySlots;
    const wrapped = function () {
      applyMergedStateToOverrideLog(getMergedOverrides(false));
      renderSosFloatingBanner();
      return orig.apply(this, arguments);
    };
    wrapped._ggumbitWrapped = true;
    renderTodaySlots = wrapped;
  }
}

// -------------------------------------------------------------
// 2. 구글 시트 GET 캐시 차단(_gasFetchSeq 가드) 및 레거시 POST 인터셉터
// -------------------------------------------------------------
const _INTERCEPT_OVERRIDE_ACTIONS = [
  'setOverride', 'deleteOverride', 'removeOverride', 'cancelSub',
  'requestSOS', 'cancelSOS', 'requestSubstitute', 'cancelSubstitute'
];

if (!window._ggumbitFetchHooked) {
  window._ggumbitFetchHooked = true;
  const _rawFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
      const method = ((init && init.method) || (typeof input === 'object' && input.method) || 'GET').toUpperCase();

      if (urlStr.indexOf('script.google.com') !== -1) {
        const reqBaseUrl = _normalizeGasBaseUrl(urlStr);
        const activeBaseUrl = _normalizeGasBaseUrl(_getActiveGasUrl());

        if (method === 'GET') {
          const reqSeq = window._gasFetchSeq || 0;
          const sep = urlStr.indexOf('?') !== -1 ? '&' : '?';
          const bustedUrl = urlStr.indexOf('_ts=') !== -1 ? urlStr : `${urlStr}${sep}_ts=${Date.now()}`;
          const isManagedSystemData = (
            typeof applyServerSystemData === 'function' &&
            urlStr.indexOf('action=getSystemData') !== -1
          );

          return _rawFetch(bustedUrl, Object.assign({}, init || {}, { cache: 'no-store' })).then(res => {
            // api-gas-sync.js의 applyServerSystemData()가 처리하는 getSystemData 요청은 중복 파싱/렌더 생략
            if (isManagedSystemData) return res;

            try {
              res.clone().json().then(j => {
                // 학교 전환·연동 해제·후속 요청이 발생했으면 이전 시트의 지연 응답을 즉시 폐기
                const nowBaseUrl = _normalizeGasBaseUrl(_getActiveGasUrl());
                if (!nowBaseUrl || nowBaseUrl !== reqBaseUrl) return;
                if (reqSeq !== (window._gasFetchSeq || 0)) return;

                if (j && typeof j === 'object' && j.overrides && typeof j.overrides === 'object') {
                  window._latestServerOverrides = Array.isArray(j.overrides) ? {} : Object.assign({}, j.overrides);
                  hookRenderTodaySlots();
                  syncPendingOverridesWithServer(true);
                  renderSosFloatingBanner();
                }
              }).catch(() => {});
            } catch (e2) {}
            return res;
          });
        }

        // 내부 명시 호출(_internalRetry: true) 및 현재 학교 URL 외의 POST는 건드리지 않음
        if (method === 'POST' && init && typeof init.body === 'string' && activeBaseUrl && reqBaseUrl === activeBaseUrl) {
          const bodyObj = JSON.parse(init.body);
          const act = String((bodyObj && bodyObj.action) || '').trim();
          const k = bodyObj && (bodyObj.slotKey || bodyObj.key || bodyObj.slot);

          if (bodyObj && k && !bodyObj._internalRetry && _INTERCEPT_OVERRIDE_ACTIONS.indexOf(act) !== -1) {
            const dObj = (bodyObj.data && typeof bodyObj.data === 'object') ? bodyObj.data : bodyObj;
            const st = String(dObj.status || '').trim();
            const stUp = st.toUpperCase();
            const sub = String(dObj.substitute || dObj.sub || '').trim();
            const prevSub = window._knownSubstitutes[k] || '';
            const pending = getPendingOverrides();
            const now = _nextPendingOverrideTs(pending, k);

            if (['deleteOverride', 'removeOverride', 'cancelSub', 'cancelSubstitute'].includes(act) || (!st && act === 'setOverride') || stUp === 'RESET' || stUp === 'CANCELLED') {
              purgeOverrideFromLocalCache(k);
              setLocalRec(k, null);
              pending[k] = {
                action: 'resetSlot',
                isPersonal: (act === 'cancelSubstitute' || !checkIsAdmin()),
                requesterName: dObj.requesterName || getCurrentVolunteerName() || '',
                prevSubstitute: prevSub,
                ts: now,
                lastRetryAt: now,
                retryCount: 0
              };
              savePendingOverrides(pending);
              scheduleUiSync();
            } else if (!sub && (['REQUESTED', 'PENDING', 'OPEN', 'WAITING', 'SUB_OPEN'].includes(stUp) || act === 'requestSubstitute')) {
              const pendingRec = Object.assign({}, dObj, {
                status: st || 'REQUESTED',
                requester: dObj.requester || dObj.origWorker || getCurrentVolunteerName() || '',
                substitute: '',
                reason: dObj.reason || '대타 요청'
              });
              setLocalRec(k, pendingRec);
              pending[k] = {
                action: 'requestPending',
                record: pendingRec,
                ts: now,
                lastRetryAt: now,
                retryCount: 0
              };
              savePendingOverrides(pending);
              persistOverrideCache(getMergedOverrides(false));
              scheduleUiSync();
            } else if (checkIsAdmin() && act === 'setOverride' && (sub === '공석' || (stUp === 'ACCEPTED' && !sub))) {
              const vacantRec = { status: 'ACCEPTED', requester: dObj.requester || '', substitute: '공석', reason: dObj.reason || '관리자 공석 처리' };
              setLocalRec(k, vacantRec);
              window._knownSubstitutes[k] = '공석';
              pending[k] = {
                action: 'setVacant',
                requester: vacantRec.requester,
                reason: vacantRec.reason,
                ts: now,
                lastRetryAt: now,
                retryCount: 0
              };
              savePendingOverrides(pending);
              persistOverrideCache(getMergedOverrides(false));
              scheduleUiSync();
            } else if (checkIsAdmin() && sub && sub !== '공석') {
              const assignedRec = Object.assign({}, dObj, { status: st || 'ACCEPTED', requester: dObj.requester || '', substitute: sub, reason: dObj.reason || '' });
              setLocalRec(k, assignedRec);
              window._knownSubstitutes[k] = sub;
              pending[k] = {
                action: 'setAssigned',
                record: assignedRec,
                ts: now,
                lastRetryAt: now,
                retryCount: 0
              };
              savePendingOverrides(pending);
              persistOverrideCache(getMergedOverrides(false));
              scheduleUiSync();
            }
          }
        }
      }
    } catch (e) {}
    return _rawFetch(input, init);
  };
}

// -------------------------------------------------------------
// 3. 로컬 상태 및 보호 큐 병합·재전송 엔진 (TTL·재시도 상한·권한 분리)
// -------------------------------------------------------------
function _isAdminOnlyPendingAction(item) {
  if (!item || item.noRetry) return false;
  if (['requestSOS', 'cancelSOS', 'setVacant', 'setAssigned'].indexOf(item.action) !== -1) return true;
  if (item.action === 'resetSlot' && !item.isPersonal) return true;
  return false;
}

function _buildRetryPayloadForPending(slotKey, item) {
  if (!item || item.noRetry) return null;
  if (item.action === 'setVacant') {
    return {
      action: 'setOverride',
      slotKey,
      data: { status: 'ACCEPTED', requester: item.requester || '', substitute: '공석', reason: item.reason || '관리자 공석 처리' },
      _internalRetry: true
    };
  }
  if (item.action === 'setAssigned' && item.record) {
    return { action: 'setOverride', slotKey, data: item.record, _internalRetry: true };
  }
  if (item.action === 'requestPending' && item.record) {
    return {
      action: 'requestSubstitute',
      slotKey,
      requester: item.record.requester || '',
      reason: item.record.reason || '대타 요청',
      _internalRetry: true
    };
  }
  if (item.action === 'resetSlot') {
    if (item.isPersonal) {
      return {
        action: 'cancelSubstitute',
        slotKey,
        requesterName: item.requesterName || getCurrentVolunteerName() || '',
        _internalRetry: true
      };
    }
    return { action: 'setOverride', slotKey, data: { status: 'RESET' }, _internalRetry: true };
  }
  if (item.action === 'requestSOS') {
    return { action: 'requestSOS', slotKey, origWorker: item.origWorker || '공석', _internalRetry: true };
  }
  if (item.action === 'cancelSOS') {
    return { action: 'cancelSOS', slotKey, _internalRetry: true };
  }
  return null;
}

function _buildLegacyFallbackPayload(slotKey, payloadObj) {
  if (!payloadObj) return null;
  if (payloadObj.action === 'requestSOS') {
    return {
      action: 'setOverride',
      slotKey,
      data: { status: 'SOS_OPEN', requester: payloadObj.origWorker || '공석', substitute: '', reason: '긴급 구인' },
      _internalRetry: true
    };
  }
  if (payloadObj.action === 'cancelSOS' || payloadObj.action === 'cancelSubstitute') {
    return { action: 'setOverride', slotKey, data: { status: 'RESET' }, _internalRetry: true };
  }
  if (payloadObj.action === 'requestSubstitute') {
    return {
      action: 'setOverride',
      slotKey,
      data: { status: 'REQUESTED', requester: payloadObj.requester || '', substitute: '', reason: payloadObj.reason || '대타 요청' },
      _internalRetry: true
    };
  }
  return null;
}

function getMergedOverrides(isConfirmedFromServer = false) {
  const hasRawServer = !!(window._latestServerOverrides && typeof window._latestServerOverrides === 'object');
  const localBase = (typeof overrideLog === 'object' && overrideLog !== null && !Array.isArray(overrideLog))
    ? Object.assign({}, overrideLog)
    : {};
  const serverBase = hasRawServer ? Object.assign({}, window._latestServerOverrides) : localBase;
  const merged = isConfirmedFromServer
    ? Object.assign({}, serverBase)
    : (hasRawServer ? Object.assign({}, localBase) : Object.assign({}, getCachedOverrides(), localBase));

  const pending = getPendingOverrides();
  const now = Date.now();
  let changed = false;
  const canConfirm = isConfirmedFromServer && hasRawServer;

  Object.keys(pending).forEach(k => {
    const item = pending[k];
    if (!item || typeof item !== 'object') {
      delete pending[k];
      changed = true;
      return;
    }

    const ttlMs = (item.action === 'confirmedLocalOnly')
      ? PENDING_CONFIRMED_GUARD_TTL_MS
      : PENDING_OVERRIDE_TTL_MS;

    // 생성 시각(ts) 기준 TTL 만료 (재시도 시 ts를 갱신하지 않으므로 영구 잔류 방지)
    if (!item.ts || (now - Number(item.ts) > ttlMs)) {
      delete pending[k];
      changed = true;
      return;
    }

    const sRec = serverBase[k];

    if (item.action === 'confirmedLocalOnly') {
      // 서버가 이미 확정 상태를 반영했거나 더 새로운 상태로 변경됐으면 즉시 가드 해제
      if (canConfirm) {
        if (item.record === null) {
          if (!(sRec && (isOpenRequestRec(sRec) || sRec.status === 'ACCEPTED'))) {
            delete pending[k];
            changed = true;
            return;
          }
        } else if (item.record && item.record.status === 'ACCEPTED') {
          if (sRec && sRec.status === 'ACCEPTED' && sRec.substitute) {
            delete pending[k];
            changed = true;
            return;
          }
        } else if (item.record && isOpenRequestRec(item.record)) {
          if (sRec) {
            delete pending[k];
            changed = true;
            return;
          }
        }
      }
      if (item.record === null) {
        delete merged[k];
        purgeOverrideFromLocalCache(k);
      } else if (item.record) {
        merged[k] = Object.assign({}, item.record);
      }
      return;
    }

    if (item.action === 'requestSOS') {
      const isNew = !!(sRec && sRec.status === 'ACCEPTED' && sRec.substitute && sRec.substitute !== '공석' && sRec.substitute !== item.prevSubstitute);
      if (canConfirm && sRec && (sRec.status === 'SOS_OPEN' || isNew)) {
        delete pending[k];
        changed = true;
      } else {
        merged[k] = { status: 'SOS_OPEN', requester: item.origWorker || '공석', substitute: '', reason: '긴급 구인' };
      }
    } else if (item.action === 'requestPending') {
      if (canConfirm && sRec && (isOpenRequestRec(sRec) || sRec.status === 'ACCEPTED')) {
        delete pending[k];
        changed = true;
      } else if (item.record) {
        merged[k] = Object.assign({}, item.record);
      }
    } else if (item.action === 'setVacant') {
      if (canConfirm && sRec && sRec.status === 'ACCEPTED' && sRec.substitute === '공석') {
        delete pending[k];
        changed = true;
      } else {
        merged[k] = { status: 'ACCEPTED', requester: item.requester || '', substitute: '공석', reason: item.reason || '관리자 공석 처리' };
      }
    } else if (item.action === 'setAssigned') {
      if (canConfirm && sRec && item.record && sRec.substitute === item.record.substitute) {
        delete pending[k];
        changed = true;
      } else if (item.record) {
        merged[k] = Object.assign({}, item.record);
      }
    } else if (item.action === 'cancelSOS' || item.action === 'resetSlot') {
      if (canConfirm && !(sRec && (isOpenRequestRec(sRec) || sRec.status === 'ACCEPTED'))) {
        delete pending[k];
        changed = true;
      } else {
        delete merged[k];
        purgeOverrideFromLocalCache(k);
      }
    } else {
      delete pending[k];
      changed = true;
    }
  });

  if (changed) savePendingOverrides(pending);
  return merged;
}

// 중앙 JSON POST 전송기 (no-cors 제거, 토큰 자동 첨부, 레거시 폴백 및 영구 거부 큐 폐기)
async function sendSosSignalToSheet(slotKey, payloadObj, showConfirmToast = false, options = {}) {
  const reqGasUrl = _getActiveGasUrl();
  if (!reqGasUrl) return { ok: false, permanent: false, code: 'NO_GAS_URL', data: null };

  const includeAuth = (options.includeAuth !== false);
  const skipAuthExpiredHandler = !!options.skipAuthExpiredHandler;
  const sentTs = options.sentTs;

  const postOpts = {
    url: reqGasUrl,
    includeAuth,
    skipAuthExpiredHandler,
    keepalive: !!options.keepalive
  };

  let res = await _postGasJsonSafe(payloadObj, postOpts);

  // 구버전 Code.gs(v1.19 이하) 호환 폴백
  if (_isUnknownPostAction(res)) {
    const fb = _buildLegacyFallbackPayload(slotKey, payloadObj);
    if (fb) {
      res = await _postGasJsonSafe(fb, postOpts);
    }
  }

  // 요청 도중 학교 전환 또는 연동 해제가 발생했으면 이전 응답 폐기
  if (_getActiveGasUrl() !== reqGasUrl) {
    return { ok: false, permanent: false, stale: true, code: 'SCHOOL_SWITCHED', data: null };
  }

  if (res.ok) {
    if (showConfirmToast) {
      if (options.successMessage) {
        showToast(options.successMessage);
      } else if (payloadObj.action === 'requestSOS') {
        showToast('✅ 구글 시트에 긴급 구인이 등록되었습니다.');
      } else if (payloadObj.action === 'cancelSOS' || payloadObj.action === 'cancelSubstitute') {
        showToast('✅ 구글 시트에 취소가 반영되었습니다.');
      }
    }
    if (typeof options.onConfirmed === 'function') {
      options.onConfirmed(res);
    }
    if (typeof fetchGasData === 'function') fetchGasData(true);
    return { ok: true, permanent: false, data: res.data, res };
  }

  const permanent = _isPermanentRejection(res);
  const errCode = res.data && res.data.code;
  const errMsg = (res.data && res.data.message) || '시트 반영에 실패했습니다.';

  if (permanent) {
    // 영구 거부 시 무한 재전송을 막기 위해 보호 큐에서 즉시 제거
    _deletePendingIfMatchingTs(slotKey, sentTs);
    if (errCode !== 'AUTH_REQUIRED' && !options.silentError) {
      showToast('⚠️ 시트 응답: ' + errMsg);
    }
    if (typeof options.onRejected === 'function') {
      options.onRejected(res);
    }
    if (typeof fetchGasData === 'function') fetchGasData(true);
  } else if (!options.silentError) {
    showToast(errCode === 'LOCK_BUSY'
      ? '⚠️ 요청이 몰려 잠시 후 자동으로 다시 반영됩니다.'
      : '⚠️ 일시적인 통신 오류로 잠시 후 자동 재시도합니다.');
  }

  return { ok: false, permanent, code: errCode, data: res.data, networkError: !!res.networkError, res };
}

function syncPendingOverridesWithServer(isConfirmedFromServer = false) {
  hookRenderTodaySlots();
  const merged = getMergedOverrides(isConfirmedFromServer);
  applyMergedStateToOverrideLog(merged);
  persistOverrideCache(merged);
  Object.keys(merged).forEach(k => {
    if (merged[k] && merged[k].substitute) window._knownSubstitutes[k] = merged[k].substitute;
  });

  const activeGasUrl = _getActiveGasUrl();
  if (activeGasUrl) {
    const pending = getPendingOverrides();
    const now = Date.now();
    const isFirst = !window._sosBootSyncedOnce;
    window._sosBootSyncedOnce = true;
    window._pendingOverridesInFlight = window._pendingOverridesInFlight || {};
    const canSendAdmin = _canSendAdminActions();
    let updated = false;

    Object.keys(pending).forEach(k => {
      const item = pending[k];
      if (!item || item.noRetry || item.action === 'confirmedLocalOnly') return;
      if (window._pendingOverridesInFlight[k]) return;

      const retries = Number(item.retryCount || 0);
      if (retries >= PENDING_OVERRIDE_MAX_RETRIES) return;

      const lastRetry = Number(item.lastRetryAt || item.ts || 0);
      if (!isFirst && (now - lastRetry < PENDING_OVERRIDE_RETRY_COOLDOWN_MS)) return;

      // 관리자 전용 항목은 유효한 세션 토큰 보유 시에만 재전송 (비관리자 AUTH_REQUIRED 팝업 방지)
      const isAdminAction = _isAdminOnlyPendingAction(item);
      if (isAdminAction && !canSendAdmin) return;

      const payload = _buildRetryPayloadForPending(k, item);
      if (!payload) return;

      const sentTs = item.ts;
      item.lastRetryAt = now;
      item.retryCount = retries + 1;
      updated = true;

      window._pendingOverridesInFlight[k] = true;
      sendSosSignalToSheet(k, payload, false, {
        sentTs,
        includeAuth: isAdminAction || item.action === 'resetSlot',
        skipAuthExpiredHandler: !isAdminAction,
        silentError: true,
        onConfirmed: () => {
          _deletePendingIfMatchingTs(k, sentTs);
          if (item.action === 'setVacant') {
            _applyConfirmedServerRec(k, { status: 'ACCEPTED', requester: item.requester || '', substitute: '공석', reason: item.reason || '관리자 공석 처리' });
          } else if (item.action === 'setAssigned' && item.record) {
            _applyConfirmedServerRec(k, item.record);
          } else if (item.action === 'requestPending' && item.record) {
            _applyConfirmedServerRec(k, item.record);
          } else if (item.action === 'requestSOS') {
            _applyConfirmedServerRec(k, { status: 'SOS_OPEN', requester: item.origWorker || '공석', substitute: '', reason: '긴급 구인' });
          } else if (item.action === 'cancelSOS' || item.action === 'resetSlot') {
            _applyConfirmedServerRec(k, null);
          }
          persistOverrideCache(getMergedOverrides(false));
          renderSosFloatingBanner();
          refreshAllVolunteerViews();
        }
      }).catch(() => {}).finally(() => {
        delete window._pendingOverridesInFlight[k];
      });
    });

    if (updated) savePendingOverrides(pending);
  }

  refreshAllVolunteerViews();
}

function bootSosSyncGuard() {
  hookRenderTodaySlots();
  syncPendingOverridesWithServer(false);
  renderSosFloatingBanner();
}

// -------------------------------------------------------------
// 4. 긴급 구인(SOS) UI 렌더러 및 요청/취소/선착순 지원 핸들러
// -------------------------------------------------------------
function formatSosSlotLabel(slotKey) {
  const [dateStr = '', timeStr = ''] = String(slotKey || '').split('_');
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return `${dateStr} ${timeStr}`;
  const dow = ['일', '월', '화', '수', '목', '금', '토'][new Date(+m[1], +m[2] - 1, +m[3]).getDay()] || '';
  return `${+m[2]}/${+m[3]}(${dow}) ${timeStr}`;
}

function renderEmptySlotAction(slotKey) {
  if (!_isValidSlotKey(slotKey)) return '';
  const rec = getMergedOverrides(false)[slotKey];
  const isSosOpen = !!(rec && rec.status === 'SOS_OPEN');
  const isPast = _isPastSlotDate(slotKey);
  const skAttr = _escSosAttr(slotKey);

  if (checkIsAdmin()) {
    return isSosOpen
      ? `<button type="button" onclick="cancelSlotSOS('${skAttr}')" class="ml-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-100 hover:bg-rose-200 text-rose-700 border border-rose-300 transition-all">⏳ 구인중 (취소)</button>`
      : `<button type="button" onclick="requestSlotSOS('${skAttr}', '공석')" class="ml-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 transition-all">🚨 구인요청</button>`;
  }

  // 지난 날짜의 긴급 구인에는 비관리자 긴급지원 버튼 미노출
  return (isSosOpen && !isPast)
    ? `<button type="button" onclick="applySlotSOS('${skAttr}')" class="ml-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition-all">✋ 긴급지원</button>`
    : '';
}

function renderSosFloatingBanner() {
  const bannerEl = document.getElementById('sosFloatingBanner');
  if (!bannerEl) return;
  const merged = getMergedOverrides(false);
  applyMergedStateToOverrideLog(merged);

  const myName = getCurrentVolunteerName();
  // 지난 날짜의 미해결 요청은 상단 플로팅 배너에서 제외 (당일 현황 해당 일자에서 직접 확인 가능)
  const openKeys = Object.keys(merged)
    .filter(k => isOpenRequestRec(merged[k]) && !_isPastSlotDate(k))
    .sort((a, b) => {
      if (!checkIsAdmin() && myName) {
        const aMine = String(merged[a].requester || '').trim() === myName ? 1 : 0;
        const bMine = String(merged[b].requester || '').trim() === myName ? 1 : 0;
        if (aMine !== bMine) return aMine - bMine;
      }
      return a.localeCompare(b);
    });

  if (!openKeys.length) {
    if (bannerEl.dataset.renderedSig) {
      bannerEl.innerHTML = '';
      bannerEl.dataset.renderedSig = '';
    }
    return;
  }

  const targetKey = openKeys[0];
  const rec = merged[targetKey];
  const skAttr = _escSosAttr(targetKey);
  const isPersonal = String(rec.status || '').trim().toUpperCase() !== 'SOS_OPEN';
  const label = escapeHtml(formatSosSlotLabel(targetKey));
  const isMine = !!(myName && String(rec.requester || '').trim() === myName);
  const badge = openKeys.length > 1
    ? `<span class="ml-1 px-1.5 py-0.5 text-[10px] font-extrabold bg-rose-100 text-rose-700 rounded-full">+${openKeys.length - 1}건</span>`
    : '';
  const subText = isPersonal
    ? `${label} (${escapeHtml(rec.requester || '봉사위원')}님${rec.reason ? ' · ' + escapeHtml(rec.reason) : ''})`
    : `${label} 공석 발생`;

  // 관리자 또는 개인 대타 요청 본인만 취소 버튼 노출 (관리자 SOS_OPEN은 일반 위원이 취소 불가)
  const canCancel = checkIsAdmin() || (isPersonal && isMine);
  const actionBtn = canCancel
    ? `<button type="button" onclick="cancelSlotSOS('${skAttr}')" class="shrink-0 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all">${isPersonal ? '요청취소' : '구인취소'}</button>`
    : `<button type="button" onclick="applySlotSOS('${skAttr}')" class="shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition-all">✋ 지원하기</button>`;

  const nextHtml = `<div class="pointer-events-auto bg-white/95 backdrop-blur-md border-2 border-rose-400 shadow-lg rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"><div class="flex items-center gap-2 min-w-0"><span class="shrink-0 w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping"></span><div class="min-w-0"><div class="text-[11px] font-extrabold text-rose-600 flex items-center"><span>${isPersonal ? '🙋 봉사 대타 요청' : '🚨 긴급 봉사 구인 요청'}</span>${badge}</div><div class="text-xs font-bold text-slate-800 truncate">${subText}</div></div></div>${actionBtn}</div>`;

  // 폴링 시 동일한 내용이면 DOM을 재생성하지 않아 ping 애니메이션 깜빡임 방지
  if (bannerEl.dataset.renderedSig !== nextHtml) {
    bannerEl.innerHTML = nextHtml;
    bannerEl.dataset.renderedSig = nextHtml;
  }
}

// 긴급 구인 전환 (②번 수정: 기존 근무자 출석(O) 기록을 로컬·서버에서 함께 초기화)
function requestSlotSOS(slotKey, origWorker) {
  if (!checkIsAdmin() || !_isValidSlotKey(slotKey)) return;
  const cur = getMergedOverrides(false)[slotKey] || null;
  const prevRec = cur ? Object.assign({}, cur) : null;
  const prevEffName = (cur && cur.status === 'ACCEPTED' && cur.substitute)
    ? cur.substitute
    : ((cur && cur.requester) || origWorker || '');
  const attRec = (typeof attendanceLog === 'object' && attendanceLog) ? attendanceLog[slotKey] : null;
  const attName = (attRec && attRec.status === 'O') ? String(attRec.name || '').trim() : '';

  // 이미 출석(O)된 슬롯을 긴급 구인으로 바꿀 때 서버 출석 기록도 X로 초기화해 신규 지원자 CONFLICT 차단
  if (attName || (prevEffName && prevEffName !== '공석') || (attRec && attRec.status === 'O')) {
    resetAttendanceForSlot(slotKey, attName || prevEffName);
  }

  const req = (cur && cur.requester && cur.requester !== '공석') ? cur.requester : (origWorker || '공석');
  const prevSub = (cur && cur.substitute && cur.substitute !== '공석') ? cur.substitute : (window._knownSubstitutes[slotKey] || '');
  const pending = getPendingOverrides();
  const now = _nextPendingOverrideTs(pending, slotKey);
  const sosRec = { status: 'SOS_OPEN', requester: req, substitute: '', reason: '긴급 구인' };

  setLocalRec(slotKey, sosRec);
  pending[slotKey] = {
    action: 'requestSOS',
    origWorker: req,
    prevSubstitute: prevSub,
    ts: now,
    lastRetryAt: now,
    retryCount: 0
  };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();

  if (!_getActiveGasUrl()) {
    showToast('🚨 긴급 구인이 로컬 일정에 등록되었습니다.');
    return;
  }

  showToast('🚨 구인 요청 전송 중...');
  sendSosSignalToSheet(
    slotKey,
    { action: 'requestSOS', slotKey, origWorker: req, _internalRetry: true },
    true,
    {
      sentTs: now,
      includeAuth: true,
      onConfirmed: () => {
        _deletePendingIfMatchingTs(slotKey, now);
        _applyConfirmedServerRec(slotKey, sosRec);
        persistOverrideCache(getMergedOverrides(false));
        renderSosFloatingBanner();
        refreshAllVolunteerViews();
      },
      onRejected: () => {
        _restorePreviousLocalRec(slotKey, prevRec, now);
      }
    }
  );
}

function cancelSlotSOS(slotKey) {
  if (!_isValidSlotKey(slotKey)) return;
  const cur = getMergedOverrides(false)[slotKey] || null;
  const myName = getCurrentVolunteerName();
  const isAdmin = checkIsAdmin();
  const isPersonal = !!(cur && String(cur.status || '').trim().toUpperCase() !== 'SOS_OPEN');
  const isMine = !!(myName && cur && String(cur.requester || '').trim() === myName);

  // 일반 위원은 본인이 등록한 개인 대타 요청만 취소 가능 (관리자 SOS_OPEN 취소 차단)
  if (!isAdmin && (!isPersonal || !isMine)) return;

  const prevRec = cur ? Object.assign({}, cur) : null;
  const prevSub = window._knownSubstitutes[slotKey] || '';
  const pending = getPendingOverrides();
  const now = _nextPendingOverrideTs(pending, slotKey);

  setLocalRec(slotKey, null);
  delete window._knownSubstitutes[slotKey];
  purgeOverrideFromLocalCache(slotKey);

  pending[slotKey] = {
    action: isPersonal ? 'resetSlot' : 'cancelSOS',
    isPersonal,
    requesterName: myName,
    prevSubstitute: prevSub,
    ts: now,
    lastRetryAt: now,
    retryCount: 0
  };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();

  if (!_getActiveGasUrl()) {
    showToast(isPersonal ? '✕ 대타 요청이 취소되었습니다.' : '⚪ 긴급 구인이 취소되었습니다.');
    return;
  }

  showToast('⚪ 취소 요청 전송 중...');
  const payload = isPersonal
    ? { action: 'cancelSubstitute', slotKey, requesterName: myName, _internalRetry: true }
    : { action: 'cancelSOS', slotKey, _internalRetry: true };

  sendSosSignalToSheet(slotKey, payload, true, {
    sentTs: now,
    includeAuth: !isPersonal || isAdmin,
    skipAuthExpiredHandler: !isAdmin,
    successMessage: isPersonal ? '✕ 대타 요청이 구글 시트에서 취소되었습니다.' : '✅ 구글 시트에 취소가 반영되었습니다.',
    onConfirmed: () => {
      _deletePendingIfMatchingTs(slotKey, now);
      _applyConfirmedServerRec(slotKey, null);
      persistOverrideCache(getMergedOverrides(false));
      renderSosFloatingBanner();
      refreshAllVolunteerViews();
    },
    onRejected: () => {
      _restorePreviousLocalRec(slotKey, prevRec, now);
    }
  });
}

// 긴급 구인(applySOS) 및 개인 대타(applySubstitute) 선착순 원자적 수락
async function applySlotSOS(slotKey) {
  const myName = getCurrentVolunteerName();
  if (!myName) {
    showToast('⚠️ 먼저 본인 확인(성함 등록)을 진행해 주세요.');
    if (typeof openModal === 'function') openModal('coverModal');
    return;
  }
  if (!_isValidSlotKey(slotKey) || isSosApplying) return;
  if (_isPastSlotDate(slotKey)) {
    showToast('⚠️ 지난 날짜의 일정에는 지원할 수 없습니다.');
    renderSosFloatingBanner();
    refreshAllVolunteerViews();
    return;
  }
  isSosApplying = true;

  const reqGasUrl = _getActiveGasUrl();
  try {
    if (!reqGasUrl) {
      showToast('⚠️ 구글 시트 연결 주소를 확인해 주세요.');
      return;
    }

    const initCur = getMergedOverrides(false)[slotKey];
    const isPersonal = !!(initCur && isOpenRequestRec(initCur) && String(initCur.status || '').trim().toUpperCase() !== 'SOS_OPEN');

    if (isPersonal && String(initCur.requester || '').trim() === myName) {
      showToast('⚠️ 본인의 대타 요청에는 지원할 수 없습니다.');
      return;
    }

    let res = isPersonal
      ? (typeof applySubstituteViaGas === 'function'
        ? await applySubstituteViaGas(slotKey, myName)
        : await _postGasJsonSafe({ action: 'applySubstitute', slotKey, applicantName: myName, _internalRetry: true }, { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }))
      : await _postGasJsonSafe(
        { action: 'applySOS', slotKey, applicantName: myName, _internalRetry: true },
        { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }
      );

    // 구버전 Code.gs(v1.19 이하) 호환 폴백 (v2.0 배포 전 임시 보호)
    if (_isUnknownPostAction(res)) {
      if (typeof fetchGasData === 'function') await fetchGasData(true);
      if (_getActiveGasUrl() !== reqGasUrl) return;
      const latest = getMergedOverrides(false)[slotKey];
      const stillOpen = isPersonal
        ? (latest && isOpenRequestRec(latest) && String(latest.requester || '').trim() !== myName)
        : (latest && latest.status === 'SOS_OPEN');
      if (stillOpen) {
        const legacyAcc = {
          status: 'ACCEPTED',
          requester: latest.requester || (isPersonal ? '' : '공석'),
          substitute: myName,
          reason: latest.reason || (isPersonal ? '대타 지원' : '긴급 구인 지원')
        };
        const fbRes = await _postGasJsonSafe(
          { action: 'setOverride', slotKey, data: legacyAcc, _internalRetry: true },
          { url: reqGasUrl, includeAuth: false, skipAuthExpiredHandler: true }
        );
        res = fbRes.ok
          ? { ok: true, networkError: false, data: { status: 'success', message: '지원 감사합니다. 일정표를 확인해주세요.', record: legacyAcc } }
          : { ok: false, networkError: fbRes.networkError, data: { status: 'error', code: (fbRes.data && fbRes.data.code) || 'ALREADY_CLOSED', message: '마감되었습니다. 지원 감사합니다.' } };
      } else {
        res = { ok: false, networkError: false, data: { status: 'error', code: 'ALREADY_CLOSED', message: '마감되었습니다. 지원 감사합니다.' } };
      }
    }

    if (_getActiveGasUrl() !== reqGasUrl) return;

    if (res.ok) {
      const serverRec = (res.data && res.data.record) || {
        status: 'ACCEPTED',
        requester: (initCur && initCur.requester) || (isPersonal ? '' : '공석'),
        substitute: myName,
        reason: (initCur && initCur.reason) || (isPersonal ? '대타 지원' : '긴급 구인 지원')
      };
      showToast((res.data && res.data.message) || '지원 감사합니다. 일정표를 확인해주세요.');
      _applyConfirmedServerRec(slotKey, serverRec);

      // 비관리자 setOverride 재전송(AUTH_REQUIRED 유발) 없이 지연 GET 역전만 30초 방어
      const pending = getPendingOverrides();
      pending[slotKey] = {
        action: 'confirmedLocalOnly',
        record: serverRec,
        ts: _nextPendingOverrideTs(pending, slotKey),
        noRetry: true
      };
      savePendingOverrides(pending);
      persistOverrideCache(getMergedOverrides(false));
      renderSosFloatingBanner();
      refreshAllVolunteerViews();
      if (typeof fetchGasData === 'function') fetchGasData(true);
      return;
    }

    // 네트워크 통신 실패 시 서버 실제 반영 여부 재조회
    if (res.networkError) {
      if (typeof fetchGasData === 'function') await fetchGasData(true);
      if (_getActiveGasUrl() !== reqGasUrl) return;
      const mergedAfterErr = getMergedOverrides(true);
      const latestAfterErr = mergedAfterErr[slotKey];
      if (latestAfterErr && latestAfterErr.status === 'ACCEPTED' && latestAfterErr.substitute === myName) {
        showToast('지원 감사합니다. 일정표를 확인해주세요.');
      } else if (latestAfterErr && isOpenRequestRec(latestAfterErr)) {
        showToast('⚠️ 일시적인 통신 오류입니다. 다시 시도해 주세요.');
      } else {
        showToast('마감되었습니다. 지원 감사합니다.');
      }
      persistOverrideCache(mergedAfterErr);
      renderSosFloatingBanner();
      refreshAllVolunteerViews();
      return;
    }

    const errCode = res.data && res.data.code;
    // 락 경합/본인 지원/입력 오류는 아직 마감된 것이 아니므로 로컬 오픈 카드를 지우지 않음
    if (errCode === 'LOCK_BUSY' || errCode === 'SELF_APPLY' || errCode === 'INVALID_INPUT') {
      showToast((res.data && res.data.message) || '요청을 처리하지 못했습니다. 다시 시도해 주세요.');
      return;
    }

    // ALREADY_CLOSED 등 실제 마감 응답 시 로컬 상태 정리 및 서버 재동기화
    _deletePendingIfMatchingTs(slotKey, null);
    showToast((res.data && res.data.message) || '마감되었습니다. 지원 감사합니다.');
    _applyConfirmedServerRec(slotKey, null);
    persistOverrideCache(getMergedOverrides(false));
    renderSosFloatingBanner();
    refreshAllVolunteerViews();
    if (typeof fetchGasData === 'function') fetchGasData(true);
  } finally {
    isSosApplying = false;
  }
}

// -------------------------------------------------------------
// 5. 개인 대타 요청/수락 및 관리자 직권 교체·공석 전환·원복
// -------------------------------------------------------------
function openSubReqModal(slotKey, origName) {
  if (!_isValidSlotKey(slotKey)) {
    showToast('⚠️ 올바르지 않은 봉사 슬롯입니다.');
    return;
  }
  if (_isPastSlotDate(slotKey)) {
    showToast('⚠️ 지난 날짜의 일정에는 대타를 요청할 수 없습니다.');
    return;
  }
  subReqTargetKey = slotKey;
  subReqTargetOrig = origName;
  const inEl = document.getElementById('subReqReasonInput');
  if (inEl) inEl.value = '';
  openModal('substituteRequestModal');
}

function submitSubstituteRequest() {
  if (isSubRequesting) return;
  const inEl = document.getElementById('subReqReasonInput');
  const reason = inEl ? inEl.value.trim() : '';
  if (!reason) {
    showToast('대타 요청 사유를 간단히 입력해 주세요.');
    return;
  }
  if (!_isValidSlotKey(subReqTargetKey)) {
    showToast('⚠️ 올바르지 않은 봉사 슬롯입니다.');
    return;
  }
  if (_isPastSlotDate(subReqTargetKey)) {
    showToast('⚠️ 지난 날짜의 일정에는 대타를 요청할 수 없습니다.');
    closeModal('substituteRequestModal');
    return;
  }

  const targetKey = subReqTargetKey;
  const myName = getCurrentVolunteerName() || subReqTargetOrig;
  const prevCur = getMergedOverrides(false)[targetKey] || null;
  const prevRec = prevCur ? Object.assign({}, prevCur) : null;
  const pendingRec = {
    status: 'REQUESTED',
    requester: myName,
    substitute: '',
    reason
  };
  const pending = getPendingOverrides();
  const now = _nextPendingOverrideTs(pending, targetKey);

  setLocalRec(targetKey, pendingRec);
  pending[targetKey] = {
    action: 'requestPending',
    record: pendingRec,
    ts: now,
    lastRetryAt: now,
    retryCount: 0
  };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  closeModal('substituteRequestModal');
  renderSosFloatingBanner();
  refreshAllVolunteerViews();

  if (!_getActiveGasUrl()) {
    showToast('🚨 대타 요청이 등록되었습니다. 동료 위원에게 노출됩니다.');
    return;
  }

  isSubRequesting = true;
  showToast('⏳ 대타 요청을 등록하는 중입니다...');
  sendSosSignalToSheet(
    targetKey,
    { action: 'requestSubstitute', slotKey: targetKey, requester: myName, reason, _internalRetry: true },
    true,
    {
      sentTs: now,
      includeAuth: false,
      skipAuthExpiredHandler: !checkIsAdmin(),
      successMessage: '🚨 대타 요청이 등록되었습니다. 동료 위원에게 노출됩니다.',
      onConfirmed: (res) => {
        _deletePendingIfMatchingTs(targetKey, now);
        _applyConfirmedServerRec(targetKey, (res && res.data && res.data.record) || pendingRec);
        persistOverrideCache(getMergedOverrides(false));
        renderSosFloatingBanner();
        refreshAllVolunteerViews();
      },
      onRejected: () => {
        _restorePreviousLocalRec(targetKey, prevRec, now);
      }
    }
  ).finally(() => {
    isSubRequesting = false;
  });
}

function cancelSubstituteRequest(slotKey) {
  cancelSlotSOS(slotKey);
}

function openSubAcceptModal(slotKey, origName) {
  const myName = getCurrentVolunteerName();
  if (!myName) {
    showToast('먼저 본인 성함을 등록해 주세요.');
    openModal('coverModal');
    return;
  }
  if (!_isValidSlotKey(slotKey)) {
    showToast('⚠️ 올바르지 않은 봉사 슬롯입니다.');
    return;
  }
  if (_isPastSlotDate(slotKey)) {
    showToast('⚠️ 지난 날짜의 일정에는 지원할 수 없습니다.');
    return;
  }

  subAcceptTargetKey = slotKey;
  const myText = document.getElementById('subAcceptMyNameText');
  const targetText = document.getElementById('subAcceptTargetNameText');
  if (myText) myText.textContent = myName;
  if (targetText) targetText.textContent = origName;
  openModal('substituteAcceptModal');
}

async function confirmSubstituteAccept() {
  const myName = getCurrentVolunteerName();
  const targetKey = subAcceptTargetKey;
  if (!targetKey || !myName || isSosApplying) return;

  if (_isPastSlotDate(targetKey)) {
    showToast('⚠️ 지난 날짜의 일정에는 지원할 수 없습니다.');
    closeModal('substituteAcceptModal');
    return;
  }

  const existing = getMergedOverrides(false)[targetKey] || {};
  if (existing.requester && String(existing.requester).trim() === myName) {
    showToast('⚠️ 본인의 대타 요청에는 지원할 수 없습니다.');
    closeModal('substituteAcceptModal');
    return;
  }

  closeModal('substituteAcceptModal');

  if (!_getActiveGasUrl()) {
    const accLocal = {
      status: 'ACCEPTED',
      requester: existing.requester || '',
      substitute: myName,
      reason: existing.reason || '대타 자원'
    };
    setLocalRec(targetKey, accLocal);
    persistOverrideCache(getMergedOverrides(false));
    renderSosFloatingBanner();
    refreshAllVolunteerViews();
    showToast(`🤝 [${myName}] 위원님의 대타 참가가 확정되었습니다! 감사드립니다.`);
    return;
  }

  // 온라인 연동 시에는 LockService 기반 선착순 applySubstitute/applySOS 경로로 단일화
  await applySlotSOS(targetKey);
}

// 근무자 교체/긴급구인/공석 전환/원복 시 이전 출석(O) 기록 초기화 및 서버 인증 동기화
function resetAttendanceForSlot(slotKey, prevWorkerName) {
  if (!slotKey || typeof attendanceLog !== 'object' || attendanceLog === null) return;
  const parts = String(slotKey).split('_');
  const datePart = parts[0] || '';
  const timePart = parts[1] || '';
  const rolePart = parts[2] || '1';

  const prevSlotAtt = attendanceLog[slotKey];
  let pendingMap = {};
  let prevPendingRec = null;
  let hadPending = false;
  try {
    const parsed = JSON.parse(getSafeItem('lib_pending_attendance') || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) pendingMap = parsed;
    if (pendingMap[slotKey] && typeof pendingMap[slotKey] === 'object') {
      prevPendingRec = pendingMap[slotKey];
      hadPending = true;
      delete pendingMap[slotKey];
      setSafeItem('lib_pending_attendance', JSON.stringify(pendingMap));
    }
  } catch (e) {
    pendingMap = {};
  }

  // 레거시 빈 이름/공석 방어: 유효한 이름이 있을 때만 서버 saveAttendanceCheck 전송
  const rawTargetName = String(
    (prevSlotAtt && prevSlotAtt.name) ||
    (prevPendingRec && prevPendingRec.name) ||
    prevWorkerName ||
    ''
  ).trim();
  const hasValidTargetName = !!(rawTargetName && rawTargetName !== '공석');
  const targetName = hasValidTargetName ? rawTargetName : '';

  const fbKey = (datePart && timePart && hasValidTargetName)
    ? `${datePart}_${timePart}_${targetName}`
    : '';
  const prevFbAtt = fbKey ? attendanceLog[fbKey] : null;
  const fbMatchesSlot = !!(prevFbAtt && (!prevFbAtt.slotKey || prevFbAtt.slotKey === slotKey));

  const wasCheckedIn = !!(
    (prevSlotAtt && prevSlotAtt.status === 'O') ||
    (fbMatchesSlot && prevFbAtt.status === 'O') ||
    hadPending
  );
  if (!prevSlotAtt && !fbMatchesSlot && !wasCheckedIn) return;

  const nowMs = Date.now();
  const prevPendingTs = prevPendingRec ? Number(prevPendingRec.ts || 0) : 0;
  const updatedTs = (prevPendingTs > 0 && nowMs <= prevPendingTs) ? (prevPendingTs + 1) : nowMs;
  const resetRec = {
    slotKey,
    date: datePart,
    time: timePart,
    roleIdx: rolePart,
    name: targetName || '공석',
    status: 'X',
    ts: updatedTs,
    updatedAtMs: updatedTs
  };

  if (prevSlotAtt || wasCheckedIn) {
    attendanceLog[slotKey] = Object.assign({}, resetRec);
  }
  if (fbMatchesSlot) {
    attendanceLog[fbKey] = Object.assign({}, prevFbAtt, { status: 'X', ts: updatedTs, updatedAtMs: updatedTs });
  }
  setSafeItem('lib_cache_attendance', JSON.stringify(attendanceLog));

  const reqGasUrl = _getActiveGasUrl();
  // 이름이 비어 있거나 '공석'인 레거시 기록은 서버 INVALID_INPUT 회피를 위해 서버 전송 생략
  if (wasCheckedIn && reqGasUrl && hasValidTargetName && datePart && timePart) {
    // 네트워크 단절 시 api-gas-sync.js 출석 대기 큐가 재전송할 수 있도록 ts·isAdmin 포함 저장
    pendingMap[slotKey] = {
      slotKey,
      date: datePart,
      time: timePart,
      roleIdx: rolePart,
      name: targetName,
      status: 'X',
      isAdmin: true,
      ts: updatedTs,
      retryCount: 0,
      lastRetryAt: updatedTs
    };
    setSafeItem('lib_pending_attendance', JSON.stringify(pendingMap));

    _postGasJsonSafe(
      {
        action: 'saveAttendanceCheck',
        slotKey,
        date: datePart,
        time: timePart,
        roleIdx: rolePart,
        name: targetName,
        status: 'X',
        _internalRetry: true
      },
      { url: reqGasUrl, includeAuth: true, keepalive: true }
    ).then(res => {
      if (_getActiveGasUrl() !== reqGasUrl) return;
      if (res.ok || _isPermanentRejection(res)) {
        try {
          const raw = JSON.parse(getSafeItem('lib_pending_attendance') || '{}');
          if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw[slotKey] && Number(raw[slotKey].ts || 0) === updatedTs) {
            delete raw[slotKey];
            setSafeItem('lib_pending_attendance', JSON.stringify(raw));
          }
        } catch (e) {}
        if (!res.ok && typeof fetchGasData === 'function') fetchGasData(true);
      }
    }).catch(() => {});
  }
}

function makeSlotVacant(slotKey, origWorker) {
  if (!checkIsAdmin() || !_isValidSlotKey(slotKey)) return;
  const existingRec = getMergedOverrides(false)[slotKey] || null;
  const prevRec = existingRec ? Object.assign({}, existingRec) : null;
  const prevEffName = (existingRec && existingRec.status === 'ACCEPTED' && existingRec.substitute)
    ? existingRec.substitute
    : ((existingRec && existingRec.requester) || origWorker || '');
  const attRec = (typeof attendanceLog === 'object' && attendanceLog) ? attendanceLog[slotKey] : null;
  const attName = (attRec && attRec.status === 'O') ? String(attRec.name || '').trim() : '';
  const req = (existingRec && existingRec.requester) || origWorker || '';
  const rec = { status: 'ACCEPTED', requester: req, substitute: '공석', reason: '관리자 공석 처리' };
  const pending = getPendingOverrides();
  const now = _nextPendingOverrideTs(pending, slotKey);

  if (attName || prevEffName !== '공석' || (attRec && attRec.status === 'O')) {
    resetAttendanceForSlot(slotKey, attName || prevEffName);
  }

  setLocalRec(slotKey, rec);
  window._knownSubstitutes[slotKey] = '공석';
  pending[slotKey] = {
    action: 'setVacant',
    requester: req,
    reason: rec.reason,
    ts: now,
    lastRetryAt: now,
    retryCount: 0
  };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
  showToast('⬜ 해당 자리가 공석으로 변경되었습니다.');

  if (_getActiveGasUrl()) {
    sendSosSignalToSheet(
      slotKey,
      { action: 'setOverride', slotKey, data: rec, _internalRetry: true },
      false,
      {
        sentTs: now,
        includeAuth: true,
        onConfirmed: () => {
          _deletePendingIfMatchingTs(slotKey, now);
          _applyConfirmedServerRec(slotKey, rec);
          persistOverrideCache(getMergedOverrides(false));
          renderSosFloatingBanner();
          refreshAllVolunteerViews();
        },
        onRejected: () => {
          _restorePreviousLocalRec(slotKey, prevRec, now);
        }
      }
    );
  }
}

function applyAdminQuickSwap(slotKey, origName) {
  if (!checkIsAdmin() || !_isValidSlotKey(slotKey)) return;
  const selectEl = document.getElementById(`adminSwapSelect_${slotKey}`);
  if (!selectEl || !selectEl.value) {
    showToast('교체할 봉사위원을 선택해 주세요.');
    return;
  }

  const newWorker = selectEl.value;
  if (newWorker === '공석') {
    makeSlotVacant(slotKey, origName);
    return;
  }

  const existingRec = getMergedOverrides(false)[slotKey] || null;
  const prevRec = existingRec ? Object.assign({}, existingRec) : null;
  const prevEffName = (existingRec && existingRec.status === 'ACCEPTED' && existingRec.substitute)
    ? existingRec.substitute
    : ((existingRec && existingRec.requester) || origName || '');
  const attRec = (typeof attendanceLog === 'object' && attendanceLog) ? attendanceLog[slotKey] : null;
  const attName = (attRec && attRec.status === 'O') ? String(attRec.name || '').trim() : '';

  if (prevEffName !== newWorker || (attRec && attRec.status === 'O' && attName !== newWorker)) {
    resetAttendanceForSlot(slotKey, attName || prevEffName);
  }

  const assignedRec = {
    status: 'ACCEPTED',
    requester: origName,
    substitute: newWorker,
    reason: '사서교사 직권 교체'
  };
  const pending = getPendingOverrides();
  const now = _nextPendingOverrideTs(pending, slotKey);

  setLocalRec(slotKey, assignedRec);
  window._knownSubstitutes[slotKey] = newWorker;
  pending[slotKey] = {
    action: 'setAssigned',
    record: assignedRec,
    ts: now,
    lastRetryAt: now,
    retryCount: 0
  };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
  showToast(`👑 [${newWorker}] 위원(으)로 직권 교체 배정되었습니다.`);

  if (_getActiveGasUrl()) {
    sendSosSignalToSheet(
      slotKey,
      { action: 'setOverride', slotKey, data: assignedRec, _internalRetry: true },
      false,
      {
        sentTs: now,
        includeAuth: true,
        onConfirmed: () => {
          _deletePendingIfMatchingTs(slotKey, now);
          _applyConfirmedServerRec(slotKey, assignedRec);
          persistOverrideCache(getMergedOverrides(false));
          renderSosFloatingBanner();
          refreshAllVolunteerViews();
        },
        onRejected: () => {
          _restorePreviousLocalRec(slotKey, prevRec, now);
        }
      }
    );
  }
}

function resetAdminSwap(slotKey) {
  if (!checkIsAdmin() || !_isValidSlotKey(slotKey)) return;
  const existingRec = getMergedOverrides(false)[slotKey] || null;
  const prevRec = existingRec ? Object.assign({}, existingRec) : null;
  const prevSub = window._knownSubstitutes[slotKey] || '';

  if (existingRec) {
    const origName = existingRec.requester || '';
    const prevEffName = (existingRec.status === 'ACCEPTED' && existingRec.substitute)
      ? existingRec.substitute
      : origName;
    const attRec = (typeof attendanceLog === 'object' && attendanceLog) ? attendanceLog[slotKey] : null;
    const attName = (attRec && attRec.status === 'O') ? String(attRec.name || '').trim() : '';
    const workerChanged = (existingRec.status === 'ACCEPTED' && prevEffName !== origName);
    const attMismatch = !!(attName && origName && attName !== origName);
    if (workerChanged || attMismatch) {
      resetAttendanceForSlot(slotKey, attName || prevEffName);
    }
  }

  const pending = getPendingOverrides();
  const now = _nextPendingOverrideTs(pending, slotKey);
  setLocalRec(slotKey, null);
  delete window._knownSubstitutes[slotKey];
  purgeOverrideFromLocalCache(slotKey);

  pending[slotKey] = {
    action: 'resetSlot',
    isPersonal: false,
    prevSubstitute: prevSub,
    ts: now,
    lastRetryAt: now,
    retryCount: 0
  };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
  showToast('✕ 원래 정규 배정자로 원상복구되었습니다.');

  if (_getActiveGasUrl()) {
    sendSosSignalToSheet(
      slotKey,
      { action: 'setOverride', slotKey, data: { status: 'RESET' }, _internalRetry: true },
      false,
      {
        sentTs: now,
        includeAuth: true,
        onConfirmed: () => {
          _deletePendingIfMatchingTs(slotKey, now);
          _applyConfirmedServerRec(slotKey, null);
          persistOverrideCache(getMergedOverrides(false));
          renderSosFloatingBanner();
          refreshAllVolunteerViews();
        },
        onRejected: () => {
          _restorePreviousLocalRec(slotKey, prevRec, now);
        }
      }
    );
  }
}

// -------------------------------------------------------------
// 6. 백그라운드 동기화 가드 및 주기적 폴링
// (초기 부팅은 js/app.js의 loadStoredCache() 직후 명시 호출)
// -------------------------------------------------------------
window.addEventListener('pageshow', (e) => {
  if (e && e.persisted) bootSosSyncGuard();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    bootSosSyncGuard();
    if (_getActiveGasUrl() && !isSosApplying && typeof fetchGasData === 'function') {
      fetchGasData(true);
    }
  }
});

setInterval(() => {
  if (_getActiveGasUrl() && !document.hidden && !isSosApplying && typeof fetchGasData === 'function') {
    fetchGasData(true);
  }
  renderSosFloatingBanner();
}, 20000);
