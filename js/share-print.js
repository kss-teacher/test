/* ==============================================================================
 * 꿈빛 (Ggumbit) - 도서관 봉사인력 자원관리 시스템
 * File: js/share-print.js
 * Description: 학교 전용 URL 생성, 클립보드 복사, QR코드 생성 및 A4/일일 활동일지 인쇄 전담 모듈
 * Dependencies: QRCode (qrcode.js CDN), GGUMBIT_CONFIG, state-utils.js, pwa-env.js
 * ============================================================================== */

/**
 * 내부 공용 클립보드 복사 유틸리티
 * - 최신 Clipboard API를 우선 시도하고, 비HTTPS/인앱 브라우저 등에서는 execCommand로 안전하게 폴백합니다.
 * @param {string} text - 클립보드에 복사할 문자열
 * @param {Function} onSuccess - 복사 성공 시 실행할 콜백
 */
function _copyTextToClipboard(text, onSuccess) {
  if (!text) return;

  const fallbackCopy = () => {
    try {
      const tArea = document.createElement('textarea');
      tArea.value = text;
      tArea.style.position = 'fixed';
      tArea.style.top = '-9999px';
      tArea.style.left = '-9999px';
      document.body.appendChild(tArea);
      tArea.focus();
      tArea.select();
      document.execCommand('copy');
      document.body.removeChild(tArea);
      if (typeof onSuccess === 'function') onSuccess();
    } catch (err) {
      showToast('⚠️ 복사에 실패했습니다. 주소를 직접 선택해 복사해 주세요.');
    }
  };

  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text)
      .then(() => {
        if (typeof onSuccess === 'function') onSuccess();
      })
      .catch(() => fallbackCopy());
  } else {
    fallbackCopy();
  }
}

/**
 * HTML 특수문자 이스케이프 헬퍼 (인쇄 템플릿 안전 삽입용)
 * @param {string} str
 * @returns {string}
 */
function _escapePrintHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 연동된 Apps Script URL을 Base64로 인코딩하여
 * 우리 학교 봉사위원 전용 원터치 접속 링크 UI를 갱신합니다.
 */
function updateDedicatedShareUI() {
  try {
    const shareCard = document.getElementById('dedicatedSchoolShareCard');
    const urlInput = document.getElementById('dedicatedShareUrlInput');
    if (!shareCard || !urlInput || !gasApiUrl) return;

    const base64Gas = btoa(gasApiUrl);
    const cleanOrigin = window.location.origin + window.location.pathname;
    const fullShareUrl = `${cleanOrigin}?lib=${encodeURIComponent(base64Gas)}`;

    urlInput.value = fullShareUrl;
    shareCard.classList.remove('hidden');

    if (typeof updateDynamicPwaManifest === 'function') {
      updateDynamicPwaManifest();
    }
  } catch (err) {
    showToast('⚠️ 전용 배포 링크 생성 중 오류가 발생했습니다.');
  }
}

/**
 * 학교 전용 접속 URL만 클립보드에 복사합니다.
 */
function copyDedicatedUrlOnly() {
  const inEl = document.getElementById('dedicatedShareUrlInput');
  if (!inEl || !inEl.value) {
    showToast('복사할 전용 URL이 없습니다. 먼저 구글 시트를 연동해 주세요.');
    return;
  }

  inEl.select();
  _copyTextToClipboard(inEl.value, () => {
    showToast('📋 학교 전용 접속 URL이 클립보드에 복사되었습니다.');
  });
}

/**
 * 학부모 봉사단 카카오톡 단톡방 공지용 맞춤 안내문을 조립하여 클립보드에 복사합니다.
 */
function copyKakaoInviteMessage() {
  const inEl = document.getElementById('dedicatedShareUrlInput');
  const shareUrl = inEl ? inEl.value.trim() : '';
  if (!shareUrl) {
    showToast('먼저 구글 시트를 연동해 주세요.');
    return;
  }

  const defaultOrg = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DEFAULT_ORG_NAME)
    ? GGUMBIT_CONFIG.DEFAULT_ORG_NAME
    : '꿈빛도서관';
  const libName = orgName || defaultOrg;

  const msg = `[${libName}] 학부모 봉사단 안내 링크입니다.\n\n아래 전용 링크를 터치하시면 별도의 설정 없이 오늘의 봉사 일정 확인 및 출석체크(O/X)를 즉시 이용하실 수 있습니다.\n\n▶ 접속 링크: ${shareUrl}`;

  _copyTextToClipboard(msg, () => {
    showToast('💬 카카오톡 맞춤 안내문이 복사되었습니다. 카톡방에 붙여넣기(Ctrl+V)하세요!');
  });
}

/**
 * 도서관 비치용 QR코드 모달을 열고 전용 접속 링크 기반 QR코드를 렌더링합니다.
 */
function openQrModal() {
  try {
    const inEl = document.getElementById('dedicatedShareUrlInput');
    const shareUrl = inEl ? inEl.value.trim() : '';
    if (!shareUrl) {
      showToast('먼저 구글 시트를 연동해 주세요.');
      return;
    }

    const defaultOrg = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DEFAULT_ORG_NAME)
      ? GGUMBIT_CONFIG.DEFAULT_ORG_NAME
      : '꿈빛도서관';

    const box = document.getElementById('qrcodeCanvasBox');
    const libNameEl = document.getElementById('qrModalLibraryName');
    if (libNameEl) {
      libNameEl.textContent = `${orgName || defaultOrg} 봉사단 전용`;
    }

    if (box && typeof QRCode !== 'undefined') {
      box.innerHTML = '';
      new QRCode(box, {
        text: shareUrl,
        width: 192,
        height: 192,
        colorDark: '#0f172a',
        colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.H
      });
    } else if (typeof QRCode === 'undefined') {
      showToast('QR코드 생성 라이브러리를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.');
      return;
    }

    openModal('qrCodeModal');
  } catch (err) {
    showToast('⚠️ QR코드 생성 중 오류가 발생했습니다.');
  }
}

/**
 * 생성된 QR코드를 A4 도서관 비치용 안내문 레이아웃으로 조립하여 인쇄합니다.
 */
function printQrFlyer() {
  try {
    const box = document.getElementById('qrcodeCanvasBox');
    const qrImg = box ? (box.querySelector('img') || box.querySelector('canvas')) : null;
    if (!qrImg) {
      showToast('QR코드를 생성 중입니다. 잠시 후 다시 시도해 주세요.');
      return;
    }

    const qrDataUrl = (qrImg.tagName === 'IMG') ? qrImg.src : qrImg.toDataURL();
    const inEl = document.getElementById('dedicatedShareUrlInput');
    const shareUrl = inEl ? inEl.value : '';

    const printDiv = document.getElementById('printArea');
    if (!printDiv) return;

    const defaultOrg = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DEFAULT_ORG_NAME)
      ? GGUMBIT_CONFIG.DEFAULT_ORG_NAME
      : '꿈빛도서관';
    const appVer = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.APP_VERSION)
      ? GGUMBIT_CONFIG.APP_VERSION
      : 'v1.19';
    const author = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.AUTHOR)
      ? GGUMBIT_CONFIG.AUTHOR
      : 'Sung soo Kim';
    const copyYear = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.COPYRIGHT_YEAR)
      ? GGUMBIT_CONFIG.COPYRIGHT_YEAR
      : '2026';

    const safeOrg = _escapePrintHtml(orgName || defaultOrg);
    const safeUrl = _escapePrintHtml(shareUrl);

    printDiv.innerHTML = `
      <div style="font-family: 'Pretendard', sans-serif; text-align: center; padding: 40px 30px;">
        <div style="border: 2px solid #0f172a; border-radius: 24px; padding: 36px 24px; max-width: 540px; margin: 0 auto; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
          <div style="font-size: 15px; font-weight: 800; color: #d97706; margin-bottom: 8px;">📚 도서관 자원봉사 안내</div>
          <h1 style="font-size: 26px; font-weight: 900; color: #0f172a; margin: 0 0 16px 0;">[${safeOrg}]</h1>
          <p style="font-size: 13px; color: #475569; margin: 0 0 24px 0; line-height: 1.6;">스마트폰 기본 카메라로 아래 QR코드를 비추시면<br>오늘의 봉사 일정 확인 및 간편 출석체크로 즉시 연결됩니다.</p>
          <div style="display: inline-block; padding: 16px; background: #ffffff; border: 2px solid #e2e8f0; border-radius: 20px; margin-bottom: 24px;">
            <img src="${qrDataUrl}" style="width: 220px; height: 220px; display: block;" alt="QR Code">
          </div>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px; font-size: 11px; color: #64748b; word-break: break-all; margin-bottom: 16px;">
            ${safeUrl}
          </div>
          <div style="font-size: 11px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 12px;">
            꿈빛 (Ggumbit) ${appVer} 도서관 봉사인력 관리 시스템 · (c) ${copyYear} ${author}
          </div>
        </div>
      </div>
    `;

    window.print();
  } catch (err) {
    showToast('⚠️ QR 안내문 인쇄 준비 중 오류가 발생했습니다.');
  }
}

/**
 * 현재 선택된 날짜(currentDateStr)의 도서관 자원봉사 일일 활동일지를
 * #printArea에 렌더링한 뒤 인쇄 대화상자를 호출합니다.
 */
function printDailyLog() {
  try {
    const printDiv = document.getElementById('printArea');
    if (!printDiv) return;

    const curDate = parseDate(currentDateStr);
    const dayNames = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DAY_NAMES_FULL)
      ? GGUMBIT_CONFIG.DAY_NAMES_FULL
      : ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
    const dayName = dayNames[curDate.getDay()];
    const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);

    let rowsHtml = '';
    (timeSlots || []).forEach(slot => {
      const sNorm = normalizeTimeStr(slot.startTime);
      const rMatch = (rosterData || []).find(
        r => r.week === weekCycle && r.day.startsWith(dayName.slice(0, 1)) && normalizeTimeStr(r.time) === sNorm
      );

      const names = [];
      for (let r = 1; r <= cap; r++) {
        const k = `${currentDateStr}_${sNorm}_${r}`;
        const rec = overrideLog ? overrideLog[k] : null;
        const orig = rMatch
          ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : '')))
          : '';
        const isAcceptedSub = !!(rec && rec.status === 'ACCEPTED' && rec.substitute);
        const effRaw = isAcceptedSub ? rec.substitute : ((rec && rec.requester) || orig || '공석');
        const effLabel = isAcceptedSub ? `${rec.substitute} (대타)` : effRaw;

        const attRec = attendanceLog
          ? (attendanceLog[k] || (effRaw && effRaw !== '공석' ? attendanceLog[`${currentDateStr}_${sNorm}_${effRaw}`] : null))
          : null;
        const att = (attRec && attRec.status === 'O') ? 'O' : 'X';

        names.push(`${_escapePrintHtml(effLabel)} [${att}]`);
      }

      rowsHtml += `
        <tr style="border-bottom: 1px solid #cbd5e1;">
          <td style="padding: 10px; border-right: 1px solid #cbd5e1; font-weight: bold; text-align: center;">${_escapePrintHtml(slot.name)}</td>
          <td style="padding: 10px; border-right: 1px solid #cbd5e1; text-align: center;">${_escapePrintHtml(slot.startTime)} ~ ${_escapePrintHtml(slot.endTime)}</td>
          <td style="padding: 10px; font-weight: bold;">${names.join('  /  ')}</td>
        </tr>
      `;
    });

    const defaultOrg = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DEFAULT_ORG_NAME)
      ? GGUMBIT_CONFIG.DEFAULT_ORG_NAME
      : '꿈빛도서관';
    const appVer = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.APP_VERSION)
      ? GGUMBIT_CONFIG.APP_VERSION
      : 'v1.19';
    const author = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.AUTHOR)
      ? GGUMBIT_CONFIG.AUTHOR
      : 'Sung soo Kim';

    printDiv.innerHTML = `
      <div style="font-family: 'Pretendard', sans-serif; padding: 20px;">
        <div style="text-align: center; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px;">
          <h1 style="font-size: 22px; margin: 0 0 6px 0; font-weight: 800;">[${_escapePrintHtml(orgName || defaultOrg)}] 도서관 자원봉사 일일 활동일지</h1>
          <p style="font-size: 13px; color: #475569; margin: 0;">일자: ${_escapePrintHtml(currentDateStr)} (${dayName}) · 순번: ${weekCycle}주차 활동일</p>
        </div>
        <table style="width: 100%; border-collapse: collapse; font-size: 12px; text-align: left; border: 1px solid #cbd5e1;">
          <thead>
            <tr style="background: #f1f5f9; border-bottom: 1px solid #cbd5e1;">
              <th style="padding: 8px; width: 120px; text-align: center; border-right: 1px solid #cbd5e1;">봉사 시간대</th>
              <th style="padding: 8px; width: 140px; text-align: center; border-right: 1px solid #cbd5e1;">활동 시간</th>
              <th style="padding: 8px;">봉사위원 명단 및 출석 현황</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div style="margin-top: 30px; display: flex; justify-content: flex-end;">
          <div style="border: 1px solid #cbd5e1; padding: 12px 24px; text-align: center; font-size: 12px; border-radius: 8px;">
            <span>사서교사 확인: __________________ (서명)</span>
          </div>
        </div>
        <p style="text-align: right; font-size: 10px; color: #94a3b8; margin-top: 24px;">꿈빛 (Ggumbit) ${appVer} · Author ${author}</p>
      </div>
    `;

    window.print();
  } catch (err) {
    showToast('⚠️ 일일 활동일지 인쇄 준비 중 오류가 발생했습니다.');
  }
}
