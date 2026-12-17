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

function openModal(modalId, pushHistory = true) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('hidden');
    if (pushHistory) {
      try {
        history.pushState({ modalId: modalId, appPage: 'modal' }, document.title);
      } catch (e) {}
    }
  }
}

function closeModal(modalId, updateHistory = true) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('hidden');
    if (updateHistory && history.state && history.state.modalId === modalId) {
      try { history.back(); } catch (e) {}
    }
  }
  if (modalId === 'adminLoginModal' && !isAdminLoggedIn && currentActiveTab === 'admin') {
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
