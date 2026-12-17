// =============================================================
// [PWA 자가치유(Auto-Healing), 설치 배너, 환경 감지 및 히스토리 제어]
// =============================================================

let deferredInstallPrompt = null;
let lastBackPressedTime = 0;

// 1. 실행 환경 감지 (카카오톡 인앱 / iOS / PWA Standalone)
function isKakaoTalkBrowser() {
  return /KAKAOTALK/i.test(navigator.userAgent);
}

function isIosDevice() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
}

function isStandaloneApp() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || (window.navigator.standalone === true);
}

// Apps Script 웹 앱 URL 유효성 검증 (공백·비정상 프로토콜·도메인 위장 차단)
function isValidGasUrl(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed || !/^https:\/\/script\.google\.com\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && parsed.hostname === 'script.google.com';
  } catch (e) {
    return false;
  }
}

// 2. PWA 매니페스트 자가치유 (학교 시트 키를 start_url에 동적 각인)
function updateDynamicPwaManifest() {
  const manifestEl = document.getElementById('pwaManifestLink');
  if (!manifestEl) return;

  const currentGas = String((typeof gasApiUrl !== 'undefined' && gasApiUrl) || safeStorage.getItem('lib_gas_url') || '').trim();
  let targetStartUrl = '.';
  if (isValidGasUrl(currentGas)) {
    try {
      targetStartUrl = './?lib=' + encodeURIComponent(btoa(currentGas));
    } catch (e) {
      targetStartUrl = '.';
    }
  }

  const dynamicManifest = {
    name: '꿈빛',
    short_name: '꿈빛',
    start_url: targetStartUrl,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#f59e0b',
    icons: [
      {
        src: "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'><rect width='192' height='192' rx='42' fill='%23f59e0b'/><path d='M44 64c14-8 34-8 52 4v72c-18-12-38-12-52-4V64zm104 0c-14-8-34-8-52 4v72c18-12 38-12 52-4V64z' fill='%23ffffff'/></svg>",
        sizes: '192x192',
        type: 'image/svg+xml'
      }
    ]
  };

  const manifestStr = 'data:application/manifest+json;utf-8,' + encodeURIComponent(JSON.stringify(dynamicManifest));
  manifestEl.setAttribute('href', manifestStr);
}

// 3. URL 파라미터(?lib=...) 자동 감지 및 시트 키 복원
function decodeLibParam(param) {
  const raw = String(param || '').trim();
  if (!raw) return '';
  if (/^https?:\/\//i.test(raw)) return raw;

  const candidates = [raw];
  try {
    const unescaped = decodeURIComponent(raw).trim();
    if (unescaped && unescaped !== raw) candidates.push(unescaped);
  } catch (e) {}

  for (const cand of candidates) {
    if (/^https?:\/\//i.test(cand)) return cand;
    try {
      // 쿼리 전달 중 '+'가 공백으로 변형된 경우와 URL-safe Base64도 안전하게 복원
      const normalized = cand.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
      const decoded = atob(padded).trim();
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch (e) {}
  }

  return '';
}

function initUrlParameters() {
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const libParam = urlParams.get('lib') || urlParams.get('gas');
    if (libParam && libParam.trim()) {
      const decoded = decodeLibParam(libParam).trim();
      if (isValidGasUrl(decoded)) {
        if (typeof gasApiUrl !== 'undefined') gasApiUrl = decoded;
        safeStorage.setItem('lib_gas_url', decoded);
        const inEl = document.getElementById('cfgGasUrlInput');
        if (inEl) inEl.value = decoded;
        showToast('🔗 학교 전용 시트 연동 키가 감지되어 자동 동기화되었습니다.');
      } else {
        showToast('⚠️ 유효하지 않은 학교 시트 연동 링크입니다. URL을 확인해 주세요.');
      }
    }

    // 카카오톡 내부 브라우저는 외부 브라우저 전환 시 파라미터 유실을 막기 위해 쿼리 유지
    if (!isKakaoTalkBrowser() && window.location.search) {
      const cleanUrl = window.location.origin + window.location.pathname;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  } catch (e) {}

  updateDynamicPwaManifest();
}

// 4. 모바일 하드웨어 뒤로가기(popstate) 모달·탭·종료 방어
function initNavigationHistory() {
  try {
    if (!history.state) {
      history.replaceState({ appPage: 'main', tab: 'today' }, document.title);
    }
  } catch (e) {}

  window.addEventListener('popstate', function () {
    const activeModals = [
      'iosInstallGuideModal', 'qrCodeModal', 'manualModal', 'resetModal',
      'disconnectModal', 'substituteAcceptModal', 'substituteRequestModal',
      'membersModal', 'scheduleAssignmentModal', 'adminLoginModal', 'coverModal'
    ];

    for (const mId of activeModals) {
      const m = document.getElementById(mId);
      if (m && !m.classList.contains('hidden') && m.style.display !== 'none') {
        closeModal(mId, false);
        return;
      }
    }

    if (typeof currentActiveTab !== 'undefined' && currentActiveTab !== 'today') {
      showTab('today', false);
      return;
    }

    const now = Date.now();
    if (now - lastBackPressedTime < 2000) {
      return;
    }
    lastBackPressedTime = now;
    showToast('뒤로 가기를 한 번 더 누르면 종료됩니다.');
    try {
      history.pushState({ appPage: 'main', tab: 'today' }, document.title);
    } catch (err) {}
  });
}

// 5. PWA 홈 화면 설치 배너 및 프롬프트 엔진
function initPwaInstallEngine() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderPwaInstallBanner();
  });

  renderPwaInstallBanner();
}

function renderPwaInstallBanner() {
  const banner = document.getElementById('pwaInstallBanner');
  if (!banner) return;

  if (isStandaloneApp()) {
    banner.classList.add('hidden');
    return;
  }

  if (isKakaoTalkBrowser()) {
    banner.className = 'rounded-2xl border border-amber-300 bg-amber-50/90 p-4 sm:p-5 shadow-xs space-y-2';
    banner.innerHTML = `
      <div class="flex items-start space-x-3">
        <span class="w-9 h-9 rounded-xl bg-amber-400 text-amber-950 flex items-center justify-center text-sm font-bold shrink-0 mt-0.5">
          <i class="fa-solid fa-comment"></i>
        </span>
        <div class="flex-grow">
          <h4 class="font-extrabold text-xs sm:text-sm text-amber-950">카카오톡 화면 안에서 열려 있습니다</h4>
          <p class="text-[11px] text-amber-900 mt-0.5 leading-relaxed">
            스마트폰 홈 화면에 진짜 앱으로 설치하시려면 <b>우측 상단 메뉴(⋮ 또는 전체)</b>를 누르고 <b>[다른 브라우저로 열기]</b>를 선택해 주세요.
          </p>
        </div>
      </div>
    `;
    banner.classList.remove('hidden');
    return;
  }

  banner.className = 'rounded-2xl border border-amber-200 bg-gradient-to-r from-amber-50 via-white to-amber-50/40 p-4 sm:p-5 shadow-xs';
  banner.innerHTML = `
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="flex items-center space-x-3">
        <div class="w-10 h-10 rounded-2xl bg-amber-500 text-white flex items-center justify-center text-lg shadow-xs shrink-0">
          <i class="fa-solid fa-book-open-reader"></i>
        </div>
        <div>
          <div class="flex items-center space-x-1.5">
            <h4 class="font-extrabold text-xs sm:text-sm text-slate-900">[꿈빛]을 스마트폰 홈 화면에 추가하세요!</h4>
            <span class="text-[10px] font-bold px-1.5 py-0.2 bg-amber-100 text-amber-800 rounded">추천</span>
          </div>
          <p class="text-[11px] text-slate-500 mt-0.5">주소창 없이 전체화면으로 열리며, 우리 학교 시트 연동이 유지됩니다.</p>
        </div>
      </div>
      <button type="button" onclick="handlePwaInstallButtonClick()" class="w-full sm:w-auto px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white font-extrabold rounded-xl text-xs transition-all shadow-xs flex items-center justify-center space-x-1.5 shrink-0">
        <i class="fa-solid fa-mobile-screen-button"></i>
        <span>홈 화면에 추가하기</span>
      </button>
    </div>
  `;
  banner.classList.remove('hidden');
}

function handlePwaInstallButtonClick() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    deferredInstallPrompt.userChoice.then((choiceResult) => {
      if (choiceResult.outcome === 'accepted') {
        showToast('🎉 꿈빛 앱이 홈 화면에 성공적으로 추가되었습니다!');
        const banner = document.getElementById('pwaInstallBanner');
        if (banner) banner.classList.add('hidden');
      }
      deferredInstallPrompt = null;
    });
    return;
  }

  if (isIosDevice()) {
    openModal('iosInstallGuideModal');
    return;
  }

  showToast('브라우저 우측 상단 메뉴(⋮)에서 [홈 화면에 추가] 또는 [앱 설치]를 선택해 주세요.');
}
