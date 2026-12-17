// =============================================================
// [긴급 구인(SOS), 대타 요청/수락, 보호 큐 및 Fetch 인터셉터 엔진]
// 의존성: js/state-utils.js(escapeHtml 등), js/api-gas.js(fetchGasData)
// =============================================================

let isSosApplying = false;
window._sosMemoryGuard = window._sosMemoryGuard || {};
window._sosCacheMemory = window._sosCacheMemory || {};
window._knownSubstitutes = window._knownSubstitutes || {};
window._latestServerOverrides = window._latestServerOverrides || null;

// 1. 공통 헬퍼 및 로컬 보호 큐 유틸리티
const checkIsAdmin = () => typeof isAdminLoggedIn !== 'undefined' && !!isAdminLoggedIn;
// escapeHtml()은 js/state-utils.js 전역 헬퍼를 공통 사용 (중복 선언 제거)
const getSafeItem = k => { try { return (typeof safeStorage !== 'undefined' && safeStorage ? safeStorage.getItem(k) : localStorage.getItem(k)) || ''; } catch (e) { return ''; } };
const setSafeItem = (k, v) => { try { (typeof safeStorage !== 'undefined' && safeStorage ? safeStorage : localStorage).setItem(k, v); } catch (e) {} };
const getCurrentVolunteerName = () => String(getSafeItem('lib_my_name') || (typeof myVolunteerName !== 'undefined' ? myVolunteerName : '') || '').trim();

function isOpenRequestRec(rec) {
  if (!rec || typeof rec !== 'object') return false;
  const st = String(rec.status || '').trim().toUpperCase();
  const sub = String(rec.substitute || '').trim();
  return !!st && !sub && !['ACCEPTED', 'RESET', 'CANCELLED', 'REJECTED', 'DONE', 'COMPLETED'].includes(st);
}

function getPendingOverrides() {
  try { return Object.assign({}, JSON.parse(getSafeItem('lib_pending_overrides') || '{}') || {}, window._sosMemoryGuard); } catch (e) { return Object.assign({}, window._sosMemoryGuard); }
}

function savePendingOverrides(map) {
  window._sosMemoryGuard = Object.assign({}, map || {});
  setSafeItem('lib_pending_overrides', JSON.stringify(window._sosMemoryGuard));
}

function getCachedOverrides() {
  try { return Object.assign({}, JSON.parse(getSafeItem('lib_cache_overrides') || '{}') || {}, window._sosCacheMemory); } catch (e) { return Object.assign({}, window._sosCacheMemory); }
}

function persistOverrideCache(map) {
  window._sosCacheMemory = Object.assign({}, map || {});
  setSafeItem('lib_cache_overrides', JSON.stringify(window._sosCacheMemory));
}

function purgeOverrideFromLocalCache(k) {
  if (!k) return;
  if (window._sosCacheMemory) delete window._sosCacheMemory[k];
  try {
    const s = JSON.parse(getSafeItem('lib_cache_overrides') || '{}') || {};
    if (s[k]) { delete s[k]; setSafeItem('lib_cache_overrides', JSON.stringify(s)); }
  } catch (e) {}
}

function setLocalRec(k, rec) {
  if (typeof overrideLog === 'object' && overrideLog !== null && !Array.isArray(overrideLog)) {
    if (rec) overrideLog[k] = rec; else delete overrideLog[k];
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

// 2. 구글 시트 GET 캐시 차단 및 POST 보호 큐 Fetch 인터셉터
if (!window._ggumbitFetchHooked) {
  window._ggumbitFetchHooked = true;
  const _rawFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
      const method = ((init && init.method) || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
      if (urlStr.indexOf('script.google.com') !== -1) {
        if (method === 'GET') {
          const sep = urlStr.indexOf('?') !== -1 ? '&' : '?';
          return _rawFetch(`${urlStr}${sep}_ts=${Date.now()}`, Object.assign({}, init || {}, { cache: 'no-store' })).then(res => {
            try {
              res.clone().json().then(j => {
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
        if (method === 'POST' && init && typeof init.body === 'string') {
          const bodyObj = JSON.parse(init.body);
          const k = bodyObj && (bodyObj.slotKey || bodyObj.key || bodyObj.slot);
          if (bodyObj && k && !bodyObj._internalRetry) {
            const act = String(bodyObj.action || '').trim();
            const dObj = (bodyObj.data && typeof bodyObj.data === 'object') ? bodyObj.data : bodyObj;
            const st = String(dObj.status || '').trim();
            const stUp = st.toUpperCase();
            const sub = String(dObj.substitute || dObj.sub || '').trim();
            const prevSub = window._knownSubstitutes[k] || '';
            const pending = getPendingOverrides();

            if (['deleteOverride', 'removeOverride', 'cancelSub'].includes(act) || (!st && act === 'setOverride') || stUp === 'RESET' || stUp === 'CANCELLED') {
              purgeOverrideFromLocalCache(k);
              if (window._latestServerOverrides) delete window._latestServerOverrides[k];
              setLocalRec(k, null);
              pending[k] = { action: 'resetSlot', prevSubstitute: prevSub, ts: Date.now() };
              savePendingOverrides(pending);
              scheduleUiSync();
            } else if (!sub && (['REQUESTED', 'PENDING', 'OPEN', 'WAITING', 'SUB_OPEN'].includes(stUp) || /sub|request/i.test(act))) {
              const pendingRec = Object.assign({}, dObj, {
                status: st || 'REQUESTED',
                requester: dObj.requester || dObj.origWorker || getCurrentVolunteerName() || '',
                substitute: '',
                reason: dObj.reason || '대타 요청'
              });
              setLocalRec(k, pendingRec);
              pending[k] = { action: 'requestPending', record: pendingRec, ts: Date.now() };
              savePendingOverrides(pending);
              persistOverrideCache(getMergedOverrides(false));
              scheduleUiSync();
            } else if (act === 'setOverride' && (sub === '공석' || (stUp === 'ACCEPTED' && !sub))) {
              const vacantRec = { status: 'ACCEPTED', requester: dObj.requester || '', substitute: '공석', reason: dObj.reason || '관리자 공석 처리' };
              setLocalRec(k, vacantRec);
              window._knownSubstitutes[k] = '공석';
              pending[k] = { action: 'setVacant', requester: vacantRec.requester, reason: vacantRec.reason, ts: Date.now() };
              savePendingOverrides(pending);
              persistOverrideCache(getMergedOverrides(false));
              scheduleUiSync();
            } else if (sub && sub !== '공석') {
              const assignedRec = Object.assign({}, dObj, { status: st || 'ACCEPTED', requester: dObj.requester || '', substitute: sub, reason: dObj.reason || '' });
              setLocalRec(k, assignedRec);
              window._knownSubstitutes[k] = sub;
              pending[k] = { action: 'setAssigned', record: assignedRec, ts: Date.now() };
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

// 3. 로컬 상태 및 보호 큐 병합·동기화 엔진
function getMergedOverrides(isConfirmedFromServer = false) {
  const hasRawServer = !!(window._latestServerOverrides && typeof window._latestServerOverrides === 'object');
  const localBase = (typeof overrideLog === 'object' && overrideLog !== null && !Array.isArray(overrideLog)) ? Object.assign({}, overrideLog) : {};
  const serverBase = hasRawServer ? Object.assign({}, window._latestServerOverrides) : localBase;
  const merged = isConfirmedFromServer ? Object.assign({}, serverBase) : (hasRawServer ? Object.assign({}, localBase) : Object.assign({}, getCachedOverrides(), localBase));

  const pending = getPendingOverrides();
  const now = Date.now();
  let changed = false;
  const canConfirm = isConfirmedFromServer && hasRawServer;

  Object.keys(pending).forEach(k => {
    const item = pending[k];
    if (!item || (now - (item.ts || 0) > 600000)) { delete pending[k]; changed = true; return; }
    const sRec = serverBase[k];

    if (item.action === 'requestSOS') {
      const isNew = !!(sRec && sRec.status === 'ACCEPTED' && sRec.substitute && sRec.substitute !== '공석' && sRec.substitute !== item.prevSubstitute);
      if (canConfirm && sRec && (sRec.status === 'SOS_OPEN' || isNew)) { delete pending[k]; changed = true; }
      else merged[k] = { status: 'SOS_OPEN', requester: item.origWorker || '공석', substitute: '', reason: '긴급 구인' };
    } else if (item.action === 'requestPending') {
      if (canConfirm && sRec && (isOpenRequestRec(sRec) || sRec.status === 'ACCEPTED')) { delete pending[k]; changed = true; }
      else if (item.record) merged[k] = Object.assign({}, item.record);
    } else if (item.action === 'setVacant') {
      if (canConfirm && sRec && sRec.status === 'ACCEPTED' && sRec.substitute === '공석') { delete pending[k]; changed = true; }
      else merged[k] = { status: 'ACCEPTED', requester: item.requester || '', substitute: '공석', reason: item.reason || '관리자 공석 처리' };
    } else if (item.action === 'setAssigned') {
      if (canConfirm && sRec && item.record && sRec.substitute === item.record.substitute) { delete pending[k]; changed = true; }
      else if (item.record) merged[k] = Object.assign({}, item.record);
    } else if (item.action === 'cancelSOS' || item.action === 'resetSlot') {
      if (canConfirm && !(sRec && (isOpenRequestRec(sRec) || sRec.status === 'ACCEPTED'))) { delete pending[k]; changed = true; }
      else { delete merged[k]; purgeOverrideFromLocalCache(k); }
    }
  });

  if (changed) savePendingOverrides(pending);
  return merged;
}

async function sendSosSignalToSheet(slotKey, payloadObj, showConfirmToast = false) {
  if (typeof gasApiUrl === 'undefined' || !gasApiUrl) return false;
  try {
    const res = await fetch(gasApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payloadObj) });
    const data = await res.json();
    if (data && data.status === 'success') {
      if (showConfirmToast) showToast(payloadObj.action === 'requestSOS' ? '✅ 구글 시트에 긴급 구인이 등록되었습니다.' : '✅ 구글 시트에 취소가 반영되었습니다.');
      if (typeof fetchGasData === 'function') fetchGasData(true);
      return true;
    }
    if (data && data.message && String(data.message).indexOf('Unknown POST action') !== -1) {
      const fb = payloadObj.action === 'requestSOS'
        ? { action: 'setOverride', slotKey, data: { status: 'SOS_OPEN', requester: payloadObj.origWorker || '공석', substitute: '', reason: '긴급 구인' }, _internalRetry: true }
        : { action: 'setOverride', slotKey, data: { status: 'RESET' }, _internalRetry: true };
      const d2 = await (await fetch(gasApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(fb) })).json();
      if (d2 && d2.status === 'success') {
        if (showConfirmToast) showToast(payloadObj.action === 'requestSOS' ? '✅ 구글 시트에 긴급 구인이 등록되었습니다.' : '✅ 구글 시트에 취소가 반영되었습니다.');
        if (typeof fetchGasData === 'function') fetchGasData(true);
        return true;
      }
    } else if (data && data.message) showToast('⚠️ 시트 응답: ' + data.message);
  } catch (e) {
    try { fetch(gasApiUrl, { method: 'POST', mode: 'no-cors', keepalive: true, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payloadObj) }).catch(() => {}); } catch (e2) {}
  }
  return false;
}

function syncPendingOverridesWithServer(isConfirmedFromServer = false) {
  hookRenderTodaySlots();
  const merged = getMergedOverrides(isConfirmedFromServer);
  applyMergedStateToOverrideLog(merged);
  persistOverrideCache(merged);
  Object.keys(merged).forEach(k => { if (merged[k] && merged[k].substitute) window._knownSubstitutes[k] = merged[k].substitute; });

  if (typeof gasApiUrl !== 'undefined' && gasApiUrl) {
    const pending = getPendingOverrides();
    const now = Date.now();
    const isFirst = !window._sosBootSyncedOnce;
    window._sosBootSyncedOnce = true;
    let updated = false;

    Object.keys(pending).forEach(k => {
      const item = pending[k];
      if (!item || (!isFirst && now - (item.ts || 0) <= 3000)) return;
      item.ts = now;
      updated = true;
      if (item.action === 'setVacant') sendSosSignalToSheet(k, { action: 'setOverride', slotKey: k, data: { status: 'ACCEPTED', requester: item.requester || '', substitute: '공석', reason: item.reason || '관리자 공석 처리' }, _internalRetry: true }, false);
      else if ((item.action === 'setAssigned' || item.action === 'requestPending') && item.record) sendSosSignalToSheet(k, { action: 'setOverride', slotKey: k, data: item.record, _internalRetry: true }, false);
      else if (item.action === 'resetSlot') sendSosSignalToSheet(k, { action: 'setOverride', slotKey: k, data: { status: 'RESET' }, _internalRetry: true }, false);
      else sendSosSignalToSheet(k, { action: item.action, slotKey: k, origWorker: item.origWorker || '공석', _internalRetry: true }, false);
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

// 4. 긴급 구인(SOS) UI 렌더러 및 요청/취소/지원 핸들러
function formatSosSlotLabel(slotKey) {
  const [dateStr = '', timeStr = ''] = String(slotKey || '').split('_');
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return `${dateStr} ${timeStr}`;
  const dow = ['일', '월', '화', '수', '목', '금', '토'][new Date(+m[1], +m[2] - 1, +m[3]).getDay()] || '';
  return `${+m[2]}/${+m[3]}(${dow}) ${timeStr}`;
}

function renderEmptySlotAction(slotKey) {
  if (!slotKey || slotKey === 'undefined') return '';
  const rec = getMergedOverrides(false)[slotKey];
  const isSosOpen = !!(rec && rec.status === 'SOS_OPEN');
  const sk = escapeHtml(slotKey);
  if (checkIsAdmin()) {
    return isSosOpen
      ? `<button type="button" onclick="cancelSlotSOS('${sk}')" class="ml-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-100 hover:bg-rose-200 text-rose-700 border border-rose-300 transition-all">⏳ 구인중 (취소)</button>`
      : `<button type="button" onclick="requestSlotSOS('${sk}', '공석')" class="ml-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 transition-all">🚨 구인요청</button>`;
  }
  return isSosOpen ? `<button type="button" onclick="applySlotSOS('${sk}')" class="ml-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition-all">✋ 긴급지원</button>` : '';
}

function renderSosFloatingBanner() {
  const bannerEl = document.getElementById('sosFloatingBanner');
  if (!bannerEl) return;
  const merged = getMergedOverrides(false);
  applyMergedStateToOverrideLog(merged);

  const myName = getCurrentVolunteerName();
  const openKeys = Object.keys(merged).filter(k => isOpenRequestRec(merged[k])).sort((a, b) => {
    if (!checkIsAdmin() && myName) {
      const aMine = String(merged[a].requester || '').trim() === myName ? 1 : 0;
      const bMine = String(merged[b].requester || '').trim() === myName ? 1 : 0;
      if (aMine !== bMine) return aMine - bMine;
    }
    return a.localeCompare(b);
  });

  if (!openKeys.length) { bannerEl.innerHTML = ''; return; }
  const targetKey = openKeys[0];
  const rec = merged[targetKey];
  const sk = escapeHtml(targetKey);
  const isPersonal = String(rec.status || '').trim().toUpperCase() !== 'SOS_OPEN';
  const label = escapeHtml(formatSosSlotLabel(targetKey));
  const isMine = !!(myName && String(rec.requester || '').trim() === myName);
  const badge = openKeys.length > 1 ? `<span class="ml-1 px-1.5 py-0.5 text-[10px] font-extrabold bg-rose-100 text-rose-700 rounded-full">+${openKeys.length - 1}건</span>` : '';
  const subText = isPersonal
    ? `${label} (${escapeHtml(rec.requester || '봉사위원')}님${rec.reason ? ' · ' + escapeHtml(rec.reason) : ''})`
    : `${label} 공석 발생`;
  const actionBtn = (checkIsAdmin() || isMine)
    ? `<button type="button" onclick="cancelSlotSOS('${sk}')" class="shrink-0 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 transition-all">${isPersonal ? '요청취소' : '구인취소'}</button>`
    : `<button type="button" onclick="applySlotSOS('${sk}')" class="shrink-0 px-3 py-1.5 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white shadow-xs transition-all">✋ 지원하기</button>`;

  bannerEl.innerHTML = `<div class="pointer-events-auto bg-white/95 backdrop-blur-md border-2 border-rose-400 shadow-lg rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"><div class="flex items-center gap-2 min-w-0"><span class="shrink-0 w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping"></span><div class="min-w-0"><div class="text-[11px] font-extrabold text-rose-600 flex items-center"><span>${isPersonal ? '🙋 봉사 대타 요청' : '🚨 긴급 봉사 구인 요청'}</span>${badge}</div><div class="text-xs font-bold text-slate-800 truncate">${subText}</div></div></div>${actionBtn}</div>`;
}

function requestSlotSOS(slotKey, origWorker) {
  if (!checkIsAdmin() || !slotKey || slotKey === 'undefined' || slotKey.indexOf('_') === -1) return;
  const cur = (typeof overrideLog === 'object' && overrideLog) ? overrideLog[slotKey] : null;
  const req = (cur && cur.requester && cur.requester !== '공석') ? cur.requester : (origWorker || '공석');
  const prevSub = (cur && cur.substitute && cur.substitute !== '공석') ? cur.substitute : (window._knownSubstitutes[slotKey] || '');

  setLocalRec(slotKey, { status: 'SOS_OPEN', requester: req, substitute: '', reason: '긴급 구인' });
  const pending = getPendingOverrides();
  pending[slotKey] = { action: 'requestSOS', origWorker: req, prevSubstitute: prevSub, ts: Date.now() };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
  showToast('🚨 구인 요청 전송 중...');
  sendSosSignalToSheet(slotKey, { action: 'requestSOS', slotKey, origWorker: req, _internalRetry: true }, true);
}

function cancelSlotSOS(slotKey) {
  const cur = getMergedOverrides(false)[slotKey];
  const myName = getCurrentVolunteerName();
  const isMine = !!(myName && cur && String(cur.requester || '').trim() === myName);
  if (!checkIsAdmin() && !isMine) return;

  const isPersonal = !!(cur && String(cur.status || '').trim().toUpperCase() !== 'SOS_OPEN');
  const prevSub = window._knownSubstitutes[slotKey] || '';
  setLocalRec(slotKey, null);
  if (window._latestServerOverrides) delete window._latestServerOverrides[slotKey];
  delete window._knownSubstitutes[slotKey];
  purgeOverrideFromLocalCache(slotKey);

  const pending = getPendingOverrides();
  pending[slotKey] = { action: isPersonal ? 'resetSlot' : 'cancelSOS', prevSubstitute: prevSub, ts: Date.now() };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
  showToast('⚪ 취소 요청 전송 중...');
  sendSosSignalToSheet(slotKey, isPersonal ? { action: 'setOverride', slotKey, data: { status: 'RESET' }, _internalRetry: true } : { action: 'cancelSOS', slotKey, _internalRetry: true }, true);
}

async function applySlotSOS(slotKey) {
  const myName = getCurrentVolunteerName();
  if (!myName) { showToast('⚠️ 먼저 본인 확인(성함 등록)을 진행해 주세요.'); if (typeof openModal === 'function') openModal('coverModal'); return; }
  if (isSosApplying) return;
  isSosApplying = true;

  try {
    if (typeof gasApiUrl === 'undefined' || !gasApiUrl) { showToast('⚠️ 구글 시트 연결 주소를 확인해 주세요.'); return; }
    const initCur = getMergedOverrides(false)[slotKey];
    const isPersonal = !!(initCur && isOpenRequestRec(initCur) && String(initCur.status || '').trim().toUpperCase() !== 'SOS_OPEN');

    if (isPersonal) {
      if (typeof fetchGasData === 'function') await fetchGasData(true);
      const latest = getMergedOverrides(false)[slotKey];
      if (!latest || !isOpenRequestRec(latest)) { showToast('마감되었습니다. 지원 감사합니다.'); renderSosFloatingBanner(); refreshAllVolunteerViews(); return; }
      if (String(latest.requester || '').trim() === myName) { showToast('⚠️ 본인의 대타 요청에는 지원할 수 없습니다.'); renderSosFloatingBanner(); return; }

      const acc = { status: 'ACCEPTED', requester: latest.requester || '', substitute: myName, reason: latest.reason || '대타 지원' };
      const dSub = await (await fetch(gasApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'setOverride', slotKey, data: acc, _internalRetry: true }) })).json();
      if (dSub && dSub.status === 'success') {
        showToast('지원 감사합니다. 일정표를 확인해주세요.');
        setLocalRec(slotKey, acc);
        if (window._latestServerOverrides) window._latestServerOverrides[slotKey] = acc;
        window._knownSubstitutes[slotKey] = myName;
        const pending = getPendingOverrides();
        pending[slotKey] = { action: 'setAssigned', record: acc, ts: Date.now() };
        savePendingOverrides(pending);
        persistOverrideCache(getMergedOverrides(false));
        renderSosFloatingBanner();
        refreshAllVolunteerViews();
        if (typeof fetchGasData === 'function') fetchGasData(true);
      } else showToast((dSub && dSub.message) || '마감되었습니다. 지원 감사합니다.');
      return;
    }

    let data = await (await fetch(gasApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'applySOS', slotKey, applicantName: myName, _internalRetry: true }) })).json();
    if (data && data.message && String(data.message).indexOf('Unknown POST action') !== -1) {
      if (typeof fetchGasData === 'function') await fetchGasData(true);
      const cur = (typeof overrideLog === 'object' && overrideLog) ? overrideLog[slotKey] : null;
      if (cur && cur.status === 'SOS_OPEN') {
        const d2 = await (await fetch(gasApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'setOverride', slotKey, data: { status: 'ACCEPTED', requester: cur.requester || '공석', substitute: myName, reason: '긴급 구인 지원' }, _internalRetry: true }) })).json();
        data = (d2 && d2.status === 'success') ? { status: 'success', message: '지원 감사합니다. 일정표를 확인해주세요.' } : { status: 'error', message: '마감되었습니다. 지원 감사합니다.' };
      } else data = { status: 'error', message: '마감되었습니다. 지원 감사합니다.' };
    }

    const pending = getPendingOverrides();
    if (data && data.status === 'success') {
      showToast(data.message || '지원 감사합니다. 일정표를 확인해주세요.');
      const acc = { status: 'ACCEPTED', requester: (overrideLog && overrideLog[slotKey] && overrideLog[slotKey].requester) || '공석', substitute: myName, reason: '긴급 구인 지원' };
      setLocalRec(slotKey, acc);
      if (window._latestServerOverrides) window._latestServerOverrides[slotKey] = acc;
      window._knownSubstitutes[slotKey] = myName;
      pending[slotKey] = { action: 'setAssigned', record: acc, ts: Date.now() };
      savePendingOverrides(pending);
    } else {
      if (pending[slotKey]) { delete pending[slotKey]; savePendingOverrides(pending); }
      showToast((data && data.message) || '마감되었습니다. 지원 감사합니다.');
      setLocalRec(slotKey, null);
      if (window._latestServerOverrides) delete window._latestServerOverrides[slotKey];
      delete window._knownSubstitutes[slotKey];
      purgeOverrideFromLocalCache(slotKey);
    }
    persistOverrideCache(getMergedOverrides(false));
    renderSosFloatingBanner();
    refreshAllVolunteerViews();
    if (typeof fetchGasData === 'function') fetchGasData(true);
  } catch (e) {
    if (typeof fetchGasData === 'function') await fetchGasData(true);
    const merged = getMergedOverrides(true);
    const latest = merged[slotKey];
    if (latest && latest.status === 'ACCEPTED' && latest.substitute === myName) showToast('지원 감사합니다. 일정표를 확인해주세요.');
    else if (latest && isOpenRequestRec(latest)) showToast('⚠️ 일시적인 통신 오류입니다. 다시 시도해 주세요.');
    else showToast('마감되었습니다. 지원 감사합니다.');
    persistOverrideCache(merged);
    renderSosFloatingBanner();
    refreshAllVolunteerViews();
  } finally {
    isSosApplying = false;
  }
}

// 5. 개인 대타 요청/수락 및 관리자 직권 교체·공석 전환·원복
function openSubReqModal(slotKey, origName) {
  subReqTargetKey = slotKey;
  subReqTargetOrig = origName;
  const inEl = document.getElementById('subReqReasonInput');
  if (inEl) inEl.value = '';
  openModal('substituteRequestModal');
}

function submitSubstituteRequest() {
  const inEl = document.getElementById('subReqReasonInput');
  const reason = inEl ? inEl.value.trim() : '';
  if (!reason) {
    showToast('대타 요청 사유를 간단히 입력해 주세요.');
    return;
  }

  const myName = safeStorage.getItem('lib_my_name') || subReqTargetOrig;
  overrideLog[subReqTargetKey] = {
    status: 'REQUESTED',
    requester: myName,
    substitute: '',
    reason: reason
  };

  safeStorage.setItem('lib_cache_overrides', JSON.stringify(overrideLog));
  closeModal('substituteRequestModal');
  refreshAllVolunteerViews();
  showToast('🚨 대타 요청이 등록되었습니다. 동료 위원에게 노출됩니다.');

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'setOverride',
        slotKey: subReqTargetKey,
        data: overrideLog[subReqTargetKey]
      })
    }).catch(() => {});
  }
}

function cancelSubstituteRequest(slotKey) {
  delete overrideLog[slotKey];
  safeStorage.setItem('lib_cache_overrides', JSON.stringify(overrideLog));
  refreshAllVolunteerViews();
  showToast('✕ 대타 요청이 취소되었습니다.');

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'setOverride',
        slotKey: slotKey,
        data: { status: 'CANCELLED' }
      })
    }).catch(() => {});
  }
}

function openSubAcceptModal(slotKey, origName) {
  const myName = safeStorage.getItem('lib_my_name') || '';
  if (!myName) {
    showToast('먼저 본인 성함을 등록해 주세요.');
    openModal('coverModal');
    return;
  }

  subAcceptTargetKey = slotKey;
  document.getElementById('subAcceptMyNameText').textContent = myName;
  document.getElementById('subAcceptTargetNameText').textContent = origName;
  openModal('substituteAcceptModal');
}

function confirmSubstituteAccept() {
  const myName = safeStorage.getItem('lib_my_name') || '';
  if (!subAcceptTargetKey || !myName) return;

  const existing = overrideLog[subAcceptTargetKey] || {};
  overrideLog[subAcceptTargetKey] = {
    status: 'ACCEPTED',
    requester: existing.requester || '',
    substitute: myName,
    reason: existing.reason || '대타 자원'
  };

  safeStorage.setItem('lib_cache_overrides', JSON.stringify(overrideLog));
  closeModal('substituteAcceptModal');
  refreshAllVolunteerViews();
  showToast(`🤝 [${myName}] 위원님의 대타 참가가 확정되었습니다! 감사드립니다.`);

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'setOverride',
        slotKey: subAcceptTargetKey,
        data: overrideLog[subAcceptTargetKey]
      })
    }).catch(() => {});
  }
}

// 근무자 교체/공석 전환/원복 시 이전 출석(O) 기록 초기화 및 서버 동기화
function resetAttendanceForSlot(slotKey, prevWorkerName) {
  if (!slotKey || typeof attendanceLog !== 'object' || attendanceLog === null) return;
  const parts = String(slotKey).split('_');
  const datePart = parts[0] || '';
  const timePart = parts[1] || '';
  const rolePart = parts[2] || '1';

  const prevSlotAtt = attendanceLog[slotKey];
  const targetName = (prevSlotAtt && prevSlotAtt.name) || prevWorkerName || '';
  const fbKey = (datePart && timePart && targetName && targetName !== '공석')
    ? `${datePart}_${timePart}_${targetName}`
    : '';
  const prevFbAtt = fbKey ? attendanceLog[fbKey] : null;
  const fbMatchesSlot = !!(prevFbAtt && (!prevFbAtt.slotKey || prevFbAtt.slotKey === slotKey));

  let hadPending = false;
  try {
    const pendingMap = JSON.parse(getSafeItem('lib_pending_attendance') || '{}') || {};
    if (pendingMap[slotKey]) {
      hadPending = true;
      delete pendingMap[slotKey];
      setSafeItem('lib_pending_attendance', JSON.stringify(pendingMap));
    }
  } catch (e) {}

  const wasCheckedIn = !!((prevSlotAtt && prevSlotAtt.status === 'O') || (fbMatchesSlot && prevFbAtt.status === 'O') || hadPending);
  if (!prevSlotAtt && !fbMatchesSlot && !wasCheckedIn) return;

  if (prevSlotAtt || wasCheckedIn) {
    attendanceLog[slotKey] = {
      slotKey: slotKey,
      date: datePart,
      time: timePart,
      roleIdx: rolePart,
      name: targetName || '공석',
      status: 'X'
    };
  }
  if (fbMatchesSlot) {
    attendanceLog[fbKey] = Object.assign({}, prevFbAtt, { status: 'X' });
  }
  setSafeItem('lib_cache_attendance', JSON.stringify(attendanceLog));

  if (wasCheckedIn && typeof gasApiUrl !== 'undefined' && gasApiUrl) {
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
        name: targetName || '공석',
        status: 'X',
        isAdmin: true,
        _internalRetry: true
      })
    }).catch(() => {});
  }
}

function makeSlotVacant(slotKey, origWorker) {
  if (!checkIsAdmin() || !slotKey) return;
  const existingRec = (typeof overrideLog === 'object' && overrideLog) ? overrideLog[slotKey] : null;
  const prevEffName = (existingRec && existingRec.status === 'ACCEPTED' && existingRec.substitute)
    ? existingRec.substitute
    : ((existingRec && existingRec.requester) || origWorker || '');
  const req = (existingRec && existingRec.requester) || origWorker || '';
  const rec = { status: 'ACCEPTED', requester: req, substitute: '공석', reason: '관리자 공석 처리' };

  if (prevEffName !== '공석' || (typeof attendanceLog === 'object' && attendanceLog && attendanceLog[slotKey] && attendanceLog[slotKey].status === 'O')) {
    resetAttendanceForSlot(slotKey, prevEffName);
  }

  setLocalRec(slotKey, rec);
  window._knownSubstitutes[slotKey] = '공석';
  const pending = getPendingOverrides();
  pending[slotKey] = { action: 'setVacant', requester: req, reason: rec.reason, ts: Date.now() };
  savePendingOverrides(pending);
  persistOverrideCache(getMergedOverrides(false));
  renderSosFloatingBanner();
  refreshAllVolunteerViews();
  showToast('⬜ 해당 자리가 공석으로 변경되었습니다.');
  if (typeof gasApiUrl !== 'undefined' && gasApiUrl) {
    fetch(gasApiUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'setOverride', slotKey, data: rec, _internalRetry: true }) })
      .then(() => { if (typeof fetchGasData === 'function') fetchGasData(true); }).catch(() => {});
  }
}

function applyAdminQuickSwap(slotKey, origName) {
  const selectEl = document.getElementById(`adminSwapSelect_${slotKey}`);
  if (!selectEl || !selectEl.value) {
    showToast('교체할 봉사위원을 선택해 주세요.');
    return;
  }
  const newWorker = selectEl.value;
  const existingRec = (typeof overrideLog === 'object' && overrideLog) ? overrideLog[slotKey] : null;
  const prevEffName = (existingRec && existingRec.status === 'ACCEPTED' && existingRec.substitute)
    ? existingRec.substitute
    : ((existingRec && existingRec.requester) || origName || '');

  if (prevEffName !== newWorker || (typeof attendanceLog === 'object' && attendanceLog && attendanceLog[slotKey] && attendanceLog[slotKey].status === 'O' && attendanceLog[slotKey].name !== newWorker)) {
    resetAttendanceForSlot(slotKey, prevEffName);
  }

  overrideLog[slotKey] = {
    status: 'ACCEPTED',
    requester: origName,
    substitute: newWorker,
    reason: '사서교사 직권 교체'
  };

  safeStorage.setItem('lib_cache_overrides', JSON.stringify(overrideLog));
  refreshAllVolunteerViews();
  showToast(`👑 [${newWorker}] 위원(으)로 직권 교체 배정되었습니다.`);

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'setOverride',
        slotKey: slotKey,
        data: overrideLog[slotKey]
      })
    }).catch(() => {});
  }
}

function resetAdminSwap(slotKey) {
  const existingRec = (typeof getMergedOverrides === 'function' ? getMergedOverrides(false)[slotKey] : null)
    || ((typeof overrideLog === 'object' && overrideLog) ? overrideLog[slotKey] : null);
  if (existingRec) {
    const origName = existingRec.requester || '';
    const prevEffName = (existingRec.status === 'ACCEPTED' && existingRec.substitute)
      ? existingRec.substitute
      : origName;
    const attRec = (typeof attendanceLog === 'object' && attendanceLog) ? attendanceLog[slotKey] : null;
    const attName = (attRec && attRec.status === 'O') ? (attRec.name || '') : '';
    const workerChanged = (existingRec.status === 'ACCEPTED' && prevEffName !== origName);
    const attMismatch = !!(attName && origName && attName !== origName);
    if (workerChanged || attMismatch) {
      resetAttendanceForSlot(slotKey, attName || prevEffName);
    }
  }

  delete overrideLog[slotKey];
  safeStorage.setItem('lib_cache_overrides', JSON.stringify(overrideLog));
  refreshAllVolunteerViews();
  showToast('✕ 원래 정규 배정자로 원상복구되었습니다.');

  if (gasApiUrl) {
    fetch(gasApiUrl, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'setOverride',
        slotKey: slotKey,
        data: { status: 'RESET' }
      })
    }).catch(() => {});
  }
}

// 6. 백그라운드 동기화 가드 및 주기적 폴링 (초기 부팅은 js/app.js의 loadStoredCache() 직후 호출)
window.addEventListener('pageshow', (e) => {
  if (e && e.persisted) bootSosSyncGuard();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    bootSosSyncGuard();
    if (typeof gasApiUrl !== 'undefined' && gasApiUrl && !isSosApplying && typeof fetchGasData === 'function') fetchGasData(true);
  }
});
setInterval(() => {
  if (typeof gasApiUrl !== 'undefined' && gasApiUrl && !document.hidden && !isSosApplying && typeof fetchGasData === 'function') fetchGasData(true);
  renderSosFloatingBanner();
}, 20000);
