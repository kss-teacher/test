// =============================================================
// [배포 센터 공유, QR코드 출력 및 일일 활동일지 인쇄 모듈]
// 의존성: QRCode.js, js/state-utils.js, js/sos-engine.js(선택),
//         js/views-today.js(_resolveSlotAttendance, _isSubRequestOpenRec - 런타임 선택)
// =============================================================

// 인쇄용 HTML 이스케이프 헬퍼 (state-utils.js 전역 escapeHtml 우선 사용)
function _escapeForPrint(val) {
  if (typeof escapeHtml === 'function') return escapeHtml(val);
  return String(val == null ? '' : val)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// 구형/인앱 브라우저용 textarea 클립보드 복사 폴백
function fallbackCopyText(text, successMsg, targetInput) {
  let copied = false;
  const tArea = document.createElement('textarea');
  tArea.value = text;
  tArea.setAttribute('readonly', '');
  tArea.style.position = 'fixed';
  tArea.style.top = '-9999px';
  tArea.style.left = '-9999px';
  tArea.style.opacity = '0';
  document.body.appendChild(tArea);

  try {
    tArea.focus();
    tArea.select();
    if (typeof tArea.setSelectionRange === 'function') {
      tArea.setSelectionRange(0, text.length);
    }
    copied = document.execCommand('copy');
  } catch (e) {
    copied = false;
  } finally {
    if (tArea.parentNode) tArea.parentNode.removeChild(tArea);
  }

  if (copied) {
    showToast(successMsg);
    return true;
  }

  if (targetInput && typeof targetInput.select === 'function') {
    try {
      targetInput.focus();
      targetInput.select();
      if (typeof targetInput.setSelectionRange === 'function') {
        targetInput.setSelectionRange(0, text.length);
      }
    } catch (e) {}
  }
  showToast('⚠️ 자동 복사가 제한되었습니다. 선택된 내용을 직접 복사해 주세요.');
  return false;
}

// 최신 Clipboard API 우선 시도 후 실패 시 execCommand 폴백
function copyTextToClipboard(text, successMsg, targetInput) {
  if (!text) return;

  if (navigator.clipboard && window.isSecureContext && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text)
      .then(() => showToast(successMsg))
      .catch(() => fallbackCopyText(text, successMsg, targetInput));
    return;
  }

  fallbackCopyText(text, successMsg, targetInput);
}

// 1. 학교 전용 접속 URL 복사
function copyDedicatedUrlOnly() {
  const inEl = document.getElementById('dedicatedShareUrlInput');
  const shareUrl = inEl ? inEl.value.trim() : '';
  if (!shareUrl) {
    showToast('먼저 구글 시트를 연동해 주세요.');
    return;
  }
  copyTextToClipboard(shareUrl, '📋 학교 전용 접속 URL이 클립보드에 복사되었습니다.', inEl);
}

// 2. 카카오톡 맞춤 안내문 복사
function copyKakaoInviteMessage() {
  const inEl = document.getElementById('dedicatedShareUrlInput');
  const shareUrl = inEl ? inEl.value.trim() : '';
  if (!shareUrl) {
    showToast('먼저 구글 시트를 연동해 주세요.');
    return;
  }

  const msg = `[${orgName || '꿈빛도서관'}] 학부모 봉사단 안내 링크입니다.\n\n아래 전용 링크를 터치하시면 별도의 설정 없이 오늘의 봉사 일정 확인 및 출석체크(O/X)를 즉시 이용하실 수 있습니다.\n\n▶ 접속 링크: ${shareUrl}`;
  copyTextToClipboard(msg, '💬 카카오톡 맞춤 안내문이 복사되었습니다. 카톡방에 붙여넣기(Ctrl+V)하세요!');
}

// 3. 도서관 비치용 QR코드 모달 열기
function openQrModal() {
  const inEl = document.getElementById('dedicatedShareUrlInput');
  const shareUrl = inEl ? inEl.value.trim() : '';
  if (!shareUrl) {
    showToast('먼저 구글 시트를 연동해 주세요.');
    return;
  }

  const box = document.getElementById('qrcodeCanvasBox');
  const libNameEl = document.getElementById('qrModalLibraryName');
  if (libNameEl) libNameEl.textContent = `${orgName || '꿈빛도서관'} 봉사단 전용`;

  if (!box) return;
  if (typeof QRCode === 'undefined') {
    showToast('QR코드 라이브러리를 불러오는 중입니다. 잠시 후 다시 시도해 주세요.');
    return;
  }

  try {
    box.innerHTML = '';
    new QRCode(box, {
      text: shareUrl,
      width: 192,
      height: 192,
      colorDark: '#0f172a',
      colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.H
    });
    openModal('qrCodeModal');
  } catch (e) {
    showToast('⚠️ QR코드 생성 중 오류가 발생했습니다.');
  }
}

// 4. 도서관 비치용 A4 QR 안내문 인쇄
function printQrFlyer() {
  const box = document.getElementById('qrcodeCanvasBox');
  const qrImg = box ? (box.querySelector('img') || box.querySelector('canvas')) : null;
  if (!qrImg) {
    showToast('QR코드를 생성 중입니다.');
    return;
  }

  let qrDataUrl = '';
  try {
    qrDataUrl = (qrImg.tagName === 'IMG') ? qrImg.src : qrImg.toDataURL('image/png');
  } catch (e) {
    showToast('⚠️ QR코드 이미지를 생성하지 못했습니다.');
    return;
  }

  if (!qrDataUrl || !/^data:image\//i.test(qrDataUrl)) {
    showToast('⚠️ 유효한 QR코드 이미지를 찾을 수 없습니다.');
    return;
  }

  const inEl = document.getElementById('dedicatedShareUrlInput');
  const shareUrl = inEl ? inEl.value.trim() : '';
  const safeOrg = _escapeForPrint(orgName || '꿈빛도서관');
  const safeShareUrl = _escapeForPrint(shareUrl);
  const safeQrSrc = _escapeForPrint(qrDataUrl);

  const printDiv = document.getElementById('printArea');
  if (!printDiv) return;

  printDiv.innerHTML = `
    <div style="font-family: sans-serif; text-align: center; padding: 40px 30px;">
      <div style="border: 2px solid #0f172a; border-radius: 24px; padding: 36px 24px; max-width: 540px; margin: 0 auto; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
        <div style="font-size: 15px; font-weight: 800; color: #d97706; margin-bottom: 8px;">📚 도서관 자원봉사 안내</div>
        <h1 style="font-size: 26px; font-weight: 900; color: #0f172a; margin: 0 0 16px 0;">[${safeOrg}]</h1>
        <p style="font-size: 13px; color: #475569; margin: 0 0 24px 0; line-height: 1.6;">스마트폰 기본 카메라로 아래 QR코드를 비추시면<br>오늘의 봉사 일정 확인 및 간편 출석체크로 즉시 연결됩니다.</p>
        <div style="display: inline-block; padding: 16px; background: #ffffff; border: 2px solid #e2e8f0; border-radius: 20px; margin-bottom: 24px;">
          <img src="${safeQrSrc}" style="width: 220px; height: 220px; display: block;" alt="QR Code">
        </div>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 14px; font-size: 11px; color: #64748b; word-break: break-all; margin-bottom: 16px;">
          ${safeShareUrl}
        </div>
        <div style="font-size: 11px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 12px;">
          꿈빛 (Ggumbit) v1.19 도서관 봉사인력 관리 시스템 · (c) 2026 Sung soo Kim
        </div>
      </div>
    </div>
  `;

  try {
    window.print();
  } catch (e) {
    showToast('⚠️ 인쇄 창을 열 수 없습니다.');
  }
}

// 인쇄용 슬롯 출석 조회 (js/views-today.js 공통 헬퍼 재사용 + 미로드 시 동일 규칙 폴백)
function _resolvePrintSlotAttendance(slotKey, dateStr, timeNorm, workerName, safeAttendance) {
  if (typeof _resolveSlotAttendance === 'function') {
    return _resolveSlotAttendance(slotKey, dateStr, timeNorm, workerName);
  }
  if (!safeAttendance || typeof safeAttendance !== 'object') return null;
  const slotAtt = safeAttendance[slotKey];
  if (slotAtt && (!slotAtt.name || slotAtt.name === workerName)) {
    return slotAtt;
  }
  const fallbackKey = (workerName && workerName !== '공석')
    ? `${dateStr}_${timeNorm}_${workerName}`
    : '';
  if (!fallbackKey) return null;
  const fbAtt = safeAttendance[fallbackKey];
  if (
    fbAtt &&
    (!fbAtt.slotKey || fbAtt.slotKey === slotKey) &&
    (!fbAtt.name || fbAtt.name === workerName)
  ) {
    return fbAtt;
  }
  return null;
}

// 인쇄용 미확정 개인 대타 요청 판별 (js/views-today.js 공통 헬퍼 재사용 + 동일 규칙 폴백)
function _isPrintSubRequestOpen(rec) {
  if (typeof _isSubRequestOpenRec === 'function') {
    return _isSubRequestOpenRec(rec);
  }
  if (!rec || typeof rec !== 'object' || rec.status === 'SOS_OPEN') return false;
  if (String(rec.substitute || '').trim()) return false;
  if (typeof isOpenRequestRec === 'function') return isOpenRequestRec(rec);
  return rec.status === 'REQUESTED';
}

// 5. 일일 봉사 활동일지 인쇄 (v2.0 화면 출석·SOS·대타 판별 로직과 100% 통일)
function printDailyLog() {
  const printDiv = document.getElementById('printArea');
  if (!printDiv) return;

  try {
    const todayFallback = (typeof getKoreaTodayStr === 'function') ? getKoreaTodayStr() : formatDate(new Date());
    let dateStr = (currentDateStr && /^\d{4}-\d{2}-\d{2}$/.test(currentDateStr))
      ? currentDateStr
      : todayFallback;
    let curDate = parseDate(dateStr);
    // 존재하지 않는 날짜(예: 2026-02-31) 방어
    if (isNaN(curDate.getTime()) || formatDate(curDate) !== dateStr) {
      dateStr = todayFallback;
      curDate = parseDate(dateStr);
    }

    const dayNames = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
    const dayName = dayNames[curDate.getDay()];
    const dayShort = dayName.slice(0, 1);
    const status = checkDayStatusClient(curDate, dateStr);

    const safeOrg = _escapeForPrint(orgName || '꿈빛도서관');
    const safeDate = _escapeForPrint(dateStr);
    const safeDay = _escapeForPrint(dayName);

    if (status && status.isClosed) {
      printDiv.innerHTML = `
        <div style="font-family: sans-serif; padding: 20px;">
          <div style="text-align: center; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px;">
            <h1 style="font-size: 22px; margin: 0 0 6px 0; font-weight: 800;">[${safeOrg}] 도서관 자원봉사 일일 활동일지</h1>
            <p style="font-size: 13px; color: #475569; margin: 0;">일자: ${safeDate} (${safeDay}) · 휴관일</p>
          </div>
          <div style="border: 1px solid #cbd5e1; border-radius: 8px; padding: 28px; text-align: center; font-size: 14px; color: #475569;">
            <b>${_escapeForPrint(status.title)}</b>로 인해 봉사 일정이 없습니다.
          </div>
          <p style="text-align: right; font-size: 10px; color: #94a3b8; margin-top: 24px;">꿈빛 (Ggumbit) v1.19 · Author Sung soo Kim</p>
        </div>
      `;
      try {
        window.print();
      } catch (e) {
        showToast('⚠️ 인쇄 창을 열 수 없습니다.');
      }
      return;
    }

    const weekCycle = calculateContinuousWeekCycle(curDate, cycleBaseDate, cycleBaseWeek, cycleType);
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
    const safeOverrides = (typeof getMergedOverrides === 'function')
      ? getMergedOverrides(false)
      : ((typeof overrideLog === 'object' && overrideLog) ? overrideLog : {});
    const safeAttendance = (typeof attendanceLog === 'object' && attendanceLog) ? attendanceLog : {};
    const slots = Array.isArray(timeSlots) ? timeSlots : [];
    const rosters = Array.isArray(rosterData) ? rosterData : [];

    let rowsHtml = '';
    slots.forEach(slot => {
      if (!slot) return;
      const sNorm = normalizeTimeStr(slot.startTime);
      const rMatch = rosters.find(
        r => r &&
          Number(r.week) === Number(weekCycle) &&
          String(r.day || '').trim().startsWith(dayShort) &&
          normalizeTimeStr(r.time) === sNorm
      );

      const names = [];
      for (let r = 1; r <= cap; r++) {
        const k = `${dateStr}_${sNorm}_${r}`;
        const rec = safeOverrides[k];
        const rawOrig = rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '';
        const orig = String(rawOrig || '').trim() || '공석';

        const isSos = !!(rec && rec.status === 'SOS_OPEN');
        const isReq = _isPrintSubRequestOpen(rec);
        const isAcc = !!(rec && rec.status === 'ACCEPTED');
        const rawEffName = isSos
          ? '공석'
          : (isAcc ? (rec.substitute || '공석') : (isReq ? (rec.requester || orig) : orig));
        const effName = String(rawEffName || '').trim() || '공석';

        // SOS_OPEN·공석 슬롯은 출석(O) 상속 방지, 일반/대타 슬롯은 이름·슬롯키 일치 출석만 인정
        const attRec = (!isSos && effName !== '공석')
          ? _resolvePrintSlotAttendance(k, dateStr, sNorm, effName, safeAttendance)
          : null;
        const att = (attRec && attRec.status === 'O') ? 'O' : 'X';

        let label = _escapeForPrint(effName);
        if (isSos) label += ' (긴급구인)';
        else if (isAcc) label += (effName === '공석' ? ' (공석 처리)' : ' (대타)');
        else if (isReq) label += ' (대타요청)';

        names.push((isSos || effName === '공석') ? label : `${label} [${att}]`);
      }

      rowsHtml += `
        <tr style="border-bottom: 1px solid #cbd5e1;">
          <td style="padding: 10px; border-right: 1px solid #cbd5e1; font-weight: bold; text-align: center;">${_escapeForPrint(slot.name)}</td>
          <td style="padding: 10px; border-right: 1px solid #cbd5e1; text-align: center;">${_escapeForPrint(slot.startTime)} ~ ${_escapeForPrint(slot.endTime)}</td>
          <td style="padding: 10px; font-weight: bold;">${names.join('  /  ')}</td>
        </tr>
      `;
    });

    if (!rowsHtml) {
      rowsHtml = `
        <tr>
          <td colspan="3" style="padding: 16px; text-align: center; color: #64748b;">등록된 봉사 시간대가 없습니다.</td>
        </tr>
      `;
    }

    printDiv.innerHTML = `
      <div style="font-family: sans-serif; padding: 20px;">
        <div style="text-align: center; border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 16px;">
          <h1 style="font-size: 22px; margin: 0 0 6px 0; font-weight: 800;">[${safeOrg}] 도서관 자원봉사 일일 활동일지</h1>
          <p style="font-size: 13px; color: #475569; margin: 0;">일자: ${safeDate} (${safeDay}) · 순번: ${weekCycle}주차 활동일</p>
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
        <p style="text-align: right; font-size: 10px; color: #94a3b8; margin-top: 24px;">꿈빛 (Ggumbit) v1.19 · Author Sung soo Kim</p>
      </div>
    `;

    try {
      window.print();
    } catch (e) {
      showToast('⚠️ 인쇄 창을 열 수 없습니다.');
    }
  } catch (err) {
    console.error('printDailyLog error:', err);
    showToast('⚠️ 일일 활동일지를 생성하는 중 오류가 발생했습니다.');
  }
}
