/* ==============================================================================
 * 꿈빛 (Ggumbit) - 도서관 봉사인력 자원관리 시스템
 * File: js/config-holidays.js
 * Description: 시스템 기본 상수(GGUMBIT_CONFIG), 요일 매핑, 연도별 공휴일 테이블
 * Load Order: 1 (가장 먼저 로드되어 state-utils.js 및 전역 모듈에서 참조)
 * ============================================================================== */

/**
 * 시스템 전역 기본 설정 상수
 * - 로컬스토리지나 구글 시트 데이터가 없을 때 사용되는 초기 기본값입니다.
 */
const GGUMBIT_CONFIG = Object.freeze({
  APP_NAME: '꿈빛',
  APP_VERSION: 'v1.19',
  AUTHOR: 'Sung soo Kim',
  COPYRIGHT_YEAR: '2026',

  // 도서관 및 관리자 초기값
  DEFAULT_ORG_NAME: '꿈빛도서관',
  DEFAULT_ADMIN_NAME: '사서교사',
  DEFAULT_ADMIN_ID: 'admin',
  DEFAULT_ADMIN_PW: 'admin1234',

  // 운영 파라미터 초기값
  DEFAULT_CYCLE_TYPE: '2주',
  DEFAULT_SLOT_CAPACITY: 2,
  DEFAULT_OPERATING_DAYS: ['월', '화', '수', '목', '금'],
  DEFAULT_AUTO_HOLIDAYS_CLOSE: true,
  DEFAULT_CYCLE_BASE_DATE: '2026-03-02',
  DEFAULT_CYCLE_BASE_WEEK: 1,

  // 기본 봉사 시간대 템플릿
  DEFAULT_TIME_SLOTS: [
    { id: 't_1', name: '오전 1차', startTime: '08:30', endTime: '10:30' },
    { id: 't_2', name: '오전 2차', startTime: '10:30', endTime: '12:30' }
  ],

  // 요일 표기 공통 상수
  DAY_NAMES_SHORT: ['일', '월', '화', '수', '목', '금', '토'],
  DAY_NAMES_FULL: ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'],
  DAY_FULL_NAME_MAP: {
    '월': '월요일',
    '화': '화요일',
    '수': '수요일',
    '목': '목요일',
    '금': '금요일',
    '토': '토요일',
    '일': '일요일'
  }
});

/**
 * 연도별 대한민국 법정공휴일 및 대체공휴일 테이블
 * - 형식: 'YYYY-MM-DD': '공휴일 명칭'
 * - 해가 바뀌거나 학교 재량휴업일(개교기념일 등)을 추가할 때 이 객체만 수정하면 됩니다.
 */
const KOREA_HOLIDAYS = {
  // === 2026년 법정공휴일 및 대체공휴일 ===
  '2026-01-01': '신정',
  '2026-02-16': '설연휴',
  '2026-02-17': '설날',
  '2026-02-18': '설연휴',
  '2026-03-01': '3·1절',
  '2026-03-02': '대체공휴일',
  '2026-05-05': '어린이날',
  '2026-05-24': '부처님오신날',
  '2026-05-25': '대체공휴일',
  '2026-06-06': '현충일',
  '2026-08-15': '광복절',
  '2026-08-17': '대체공휴일',
  '2026-09-24': '추석연휴',
  '2026-09-25': '추석',
  '2026-09-26': '추석연휴',
  '2026-10-03': '개천절',
  '2026-10-05': '대체공휴일',
  '2026-10-09': '한글날',
  '2026-12-25': '성탄절'

  // === 2027년 이후 공휴일 및 학교 재량휴업일 추가 영역 ===
  // 예: '2027-01-01': '신정',
  // 예: '2027-05-01': '개교기념일'
};

/**
 * 특정 날짜 문자열('YYYY-MM-DD')의 공휴일 명칭을 반환합니다.
 * @param {string} dateStr - 'YYYY-MM-DD' 형식의 날짜 문자열
 * @returns {string} 공휴일 명칭 (공휴일이 아니면 빈 문자열 반환)
 */
function getHolidayName(dateStr) {
  try {
    if (!dateStr || typeof dateStr !== 'string') return '';
    return KOREA_HOLIDAYS[dateStr.trim()] || '';
  } catch (e) {
    return '';
  }
}
