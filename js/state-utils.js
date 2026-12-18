// =============================================================
// [전역 상태 변수, safeStorage, 날짜/주차 계산 및 모달/토스트 유틸]
// =============================================================

// 1. 안전 로컬스토리지 래퍼 (In-Memory Fallback)
const memoryStore = {};
const safeStorage = {
  getItem(key) {
    try { return localStorage.getItem(key); } catch (e) { return memoryStore[key] || null; }
  },
  setItem(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { memoryStore[key] = String(value); }
  },
  removeItem(key) {
    try { localStorage.removeItem(key); } catch (e) { delete memoryStore[key]; }
  }
};

// 공통 HTML 이스케이프 헬퍼 (뷰·인쇄·SOS 모듈 공통 사용)
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 2. 토스트 알림 및 모달 제어
function showToast(message) {
  const rawMsg = String(message || '');
  if (typeof isAdminLoggedIn !== 'undefined' && !isAdminLoggedIn && (rawMsg.includes('구글 스프레드시트') || rawMsg.includes('동기화') || rawMsg.includes('연결되었습니다'))) {
    return;
  }

  const existing = document.getElementById('toastNotification');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.id = 'toastNotification';
  toast.className = 'fixed top-4 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-2xl bg-slate-900/90 backdrop-blur-md text-white text-xs font-bold shadow-2xl transition-all duration-300 flex items-center space-x-2 border border-slate-700/60 max-w-sm text-center';
  toast.innerHTML = `<span>${escapeHtml(rawMsg)}</span>`;
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translate(-50%, -10px)';
    setTimeout(() => toast.remove(), 300);
  }, 2500);
}

// 앱 내 모든 모달 ID 목록 (js/pwa-env.js의 popstate 제어와 공통 기준 유지)
const GGUMBIT_MODAL_IDS = [
  'iosInstallGuideModal', 'qrCodeModal', 'manualModal', 'resetModal',
  'disconnectModal', 'substituteAcceptModal', 'substituteRequestModal',
  'membersModal', 'scheduleAssignmentModal', 'adminLoginModal', 'coverModal'
];

// closeModal()이 자체 호출한 history.back()의 비동기 popstate를 1회 무시하기 위한 가드
const CLOSE_MODAL_POPSTATE_TTL_MS = 500;
let _suppressedCloseModalPopstateCount = 0;
let _suppressedCloseModalPopstateTimer = null;

// 프로그램적 history.back() 직후 도착할 popstate 이벤트를 1회 억제 예약 (TTL 경과 시 자동 해제)
function _markCloseModalPopstateSuppressed() {
  _suppressedCloseModalPopstateCount += 1;
  if (_suppressedCloseModalPopstateTimer) {
    clearTimeout(_suppressedCloseModalPopstateTimer);
  }
  _suppressedCloseModalPopstateTimer = setTimeout(() => {
    _suppressedCloseModalPopstateCount = 0;
    _suppressedCloseModalPopstateTimer = null;
  }, CLOSE_MODAL_POPSTATE_TTL_MS);
}

// js/pwa-env.js popstate 핸들러에서 호출: closeModal()이 유발한 이벤트면 소비 후 true 반환
function consumeSuppressedCloseModalPopstate() {
  if (_suppressedCloseModalPopstateCount > 0) {
    _suppressedCloseModalPopstateCount -= 1;
    if (_suppressedCloseModalPopstateCount === 0 && _suppressedCloseModalPopstateTimer) {
      clearTimeout(_suppressedCloseModalPopstateTimer);
      _suppressedCloseModalPopstateTimer = null;
    }
    return true;
  }
  return false;
}

// 지정한 모달 외에 현재 화면에 열려 있는 다른 모달 존재 여부 확인
function _hasAnyOtherVisibleModal(excludeId) {
  return GGUMBIT_MODAL_IDS.some(id => {
    if (id === excludeId) return false;
    const el = document.getElementById(id);
    return !!(el && !el.classList.contains('hidden') && el.style.display !== 'none');
  });
}

// 모달 열기: 동일 모달 재호출·직전 모달 비히스토리 전환 시 replaceState로 고아 항목 방지
function openModal(modalId, pushHistory = true) {
  const modal = document.getElementById(modalId);
  if (!modal) return;

  const wasHidden = modal.classList.contains('hidden') || modal.style.display === 'none';
  modal.classList.remove('hidden');

  if (!pushHistory) return;
  try {
    const curState = history.state || null;
    const nextState = {
      modalId: modalId,
      appPage: 'modal',
      tab: (typeof currentActiveTab !== 'undefined' && currentActiveTab) ? currentActiveTab : 'today'
    };

    if (!wasHidden && curState && curState.modalId === modalId) {
      // 이미 열린 동일 모달이 다시 호출된 경우 중복 히스토리 적재 방지
      history.replaceState(nextState, document.title);
    } else if (
      curState &&
      curState.appPage === 'modal' &&
      curState.modalId !== modalId &&
      !_hasAnyOtherVisibleModal(modalId)
    ) {
      // 이전 모달을 closeModal(prevId, false)로 닫은 직후 새 모달을 연 경우 기존 modal 항목 덮어쓰기
      history.replaceState(nextState, document.title);
    } else {
      history.pushState(nextState, document.title);
    }
  } catch (e) {}
}

// 모달 닫기: 실제 표시 중인 모달에 한해 history.back()을 호출하고 자체 popstate 1회 억제 예약
function closeModal(modalId, updateHistory = true) {
  const modal = document.getElementById(modalId);
  const wasVisible = !!(modal && !modal.classList.contains('hidden') && modal.style.display !== 'none');

  if (modal) {
    modal.classList.add('hidden');
    if (updateHistory && wasVisible) {
      let matchesHistory = false;
      try {
        matchesHistory = !!(history.state && history.state.modalId === modalId);
      } catch (e) {
        matchesHistory = false;
      }

      if (matchesHistory) {
        _markCloseModalPopstateSuppressed();
        try {
          history.back();
        } catch (e) {
          // history.back() 실행 자체가 실패한 경우 예약한 억제 플래그를 즉시 되돌림
          consumeSuppressedCloseModalPopstate();
        }
      }
    }
  }

  if (
    modalId === 'adminLoginModal' &&
    typeof isAdminLoggedIn !== 'undefined' && !isAdminLoggedIn &&
    typeof currentActiveTab !== 'undefined' && currentActiveTab === 'admin' &&
    typeof showTab === 'function'
  ) {
    showTab('today', false);
  }
}

// 3. 전역 상태 변수
let currentDateStr = '';
let currentActiveTab = 'today';

let orgName = '꿈빛도서관';
let adminName = '사서교사';
let adminId = 'admin';
let adminPw = 'admin1234';
let isAdminLoggedIn = false;
let gasApiUrl = '';
let connectedSheetUrl = '';
let connectedSheetId = '';

let cycleType = '2주';
let slotCapacity = 2;
let operatingDays = ['월', '화', '수', '목', '금'];
let autoHolidaysClose = true;
let cycleBaseDate = '2026-03-02';
let cycleBaseWeek = 1;
let timeSlots = [
  { id: 't_1', name: '오전 1차', startTime: '08:30', endTime: '10:30' },
  { id: 't_2', name: '오전 2차', startTime: '10:30', endTime: '12:30' }
];

let membersData = [];
let rosterData = [];
let overrideLog = {};
let attendanceLog = {};
let serverTodayKst = '';
let myVolunteerName = '';
const _initKstParts = getKoreaTodayStr().split('-');
let calendarYear = parseInt(_initKstParts[0], 10) || new Date().getFullYear();
let calendarMonth = parseInt(_initKstParts[1], 10) || (new Date().getMonth() + 1);
let rosterFilterWeek = 0;
let activeEditingSlotId = null;

let subReqTargetKey = '';
let subReqTargetOrig = '';
let subAcceptTargetKey = '';

// 4. 날짜, 시간 및 순환 주차 계산 유틸리티
function formatDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getKoreaTodayStr() {
  if (serverTodayKst && /^\d{4}-\d{2}-\d{2}$/.test(serverTodayKst)) {
    return serverTodayKst;
  }
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === 'year').value;
    const m = parts.find(p => p.type === 'month').value;
    const d = parts.find(p => p.type === 'day').value;
    return `${y}-${m}-${d}`;
  } catch (e) {
    return formatDate(new Date());
  }
}

function parseDate(s) {
  if (!s) return new Date();
  const p = String(s).trim().split('-');
  if (p.length !== 3) return new Date();
  const y = parseInt(p[0], 10);
  const m = parseInt(p[1], 10);
  const d = parseInt(p[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return new Date();
  return new Date(y, m - 1, d);
}

function normalizeTimeStr(t) {
  if (!t) return '';
  const s = String(t).trim();
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) {
    return String(m[1]).padStart(2, '0') + ':' + m[2];
  }
  return s;
}

// 해당 날짜가 속한 주의 월요일(UTC 00:00:00) 타임스탬프 반환 (주중 분할 및 DST 오차 방지)
function getMondayUtcMs(dObj) {
  const safeDate = (dObj instanceof Date && !isNaN(dObj.getTime())) ? dObj : new Date();
  const utcMs = Date.UTC(safeDate.getFullYear(), safeDate.getMonth(), safeDate.getDate());
  const utcDay = new Date(utcMs).getUTCDay(); // 0: 일, 1: 월, ..., 6: 토
  const daysFromMonday = (utcDay === 0) ? 6 : (utcDay - 1);
  return utcMs - daysFromMonday * 24 * 60 * 60 * 1000;
}

function calculateContinuousWeekCycle(curDate, bDateStr, bWeek, cType) {
  const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
  const curMondayMs = getMondayUtcMs(curDate);
  const baseMondayMs = getMondayUtcMs(parseDate(bDateStr || '2026-03-02'));
  const diffWeeks = Math.round((curMondayMs - baseMondayMs) / WEEK_MS);
  const limit = (cType === '1주') ? 1 : ((cType === '1달') ? 4 : 2);
  const baseWeekNum = Math.max(1, parseInt(bWeek, 10) || 1);
  let cycle = (baseWeekNum - 1 + diffWeeks) % limit;
  if (cycle < 0) cycle += limit;
  return cycle + 1;
}

function checkDayStatusClient(dObj, dStr) {
  const day = dObj.getDay();
  const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const dayShort = dayNames[day];

  const opDays = (operatingDays && operatingDays.length > 0) ? operatingDays : ['월', '화', '수', '목', '금'];
  if (!opDays.includes(dayShort)) {
    return { isClosed: true, title: `${dayShort}요일 정기휴관` };
  }

  if (autoHolidaysClose) {
    const holMap = (typeof HOLIDAYS === 'object' && HOLIDAYS !== null) ? HOLIDAYS : {
      '2026-01-01': '신정', '2026-02-16': '설연휴', '2026-02-17': '설날', '2026-02-18': '설연휴',
      '2026-03-01': '3·1절', '2026-03-02': '대체공휴일(3·1절)', '2026-05-01': '노동절', '2026-05-05': '어린이날',
      '2026-05-24': '부처님오신날', '2026-05-25': '대체공휴일(부처님오신날)', '2026-06-03': '제9회 전국동시지방선거',
      '2026-06-06': '현충일', '2026-07-17': '제헌절', '2026-08-15': '광복절', '2026-08-17': '대체공휴일(광복절)',
      '2026-09-24': '추석연휴', '2026-09-25': '추석', '2026-09-26': '추석연휴', '2026-10-03': '개천절',
      '2026-10-05': '대체공휴일(개천절)', '2026-10-09': '한글날', '2026-12-25': '성탄절'
    };
    if (Object.prototype.hasOwnProperty.call(holMap, dStr) && holMap[dStr]) {
      return { isClosed: true, title: holMap[dStr] };
    }
  }

  return { isClosed: false, title: '' };
}
