// =============================================================
// [엑셀 표준 양식 다운로드 및 드래그&드롭 일괄 업로드 엔진 v2.0]
// 정비 내역: 이중 병합 문법 파손 및 diff 생략 구간 완전 복구 (전체 클린 버전)
// 의존성: XLSX(SheetJS CDN),
//         js/state-utils.js(safeStorage, showToast, normalizeTimeStr),
//         js/pwa-env.js(normalizeGasUrlKey),
//         js/api-gas-sync.js(syncExcelBatchToGas, fetchGasData),
//         js/app.js(renderAllViews)
// =============================================================

let isExcelUploading = false;

// -------------------------------------------------------------
// 0. 내부 유틸리티 (학교 전환 경합 비교, 엑셀 시간 셀 안전 파싱)
// -------------------------------------------------------------

// 현재 활성화된 구글 시트 웹 앱 URL 반환 (학교 전환·연동 해제 경합 비교용)
function _getActiveExcelGasUrl() {
  return String(typeof gasApiUrl !== 'undefined' ? gasApiUrl : '').trim();
}

// 비교용 GAS URL 정규화 (쿼리/해시/끝 슬래시 제거)
function _isSameExcelGasUrl(urlA, urlB) {
  const norm = (u) => {
    const clean = String(u || '').split('#')[0].split('?')[0].trim();
    return (typeof normalizeGasUrlKey === 'function')
      ? normalizeGasUrlKey(clean)
      : clean.replace(/\/+$/, '');
  };
  const keyA = norm(urlA);
  const keyB = norm(urlB);
  return !!(keyA && keyB && keyA === keyB);
}

// 엑셀 시간 셀 안전 파싱 (일반/시간 숫자 소수·날짜+시간 시리얼·오전/오후·괄호 라벨·범위 문자열 대응)
function _parseExcelTimeValue(formattedVal, rawVal) {
  const fmtStr = String(formattedVal == null ? '' : formattedVal).trim();
  const timePatternHint = /[:시]|(?:\bam\b|\bpm\b)|오전|오후/i;

  // 1) 엑셀 숫자 시리얼(시간 소수 0~1 또는 날짜+시간 소수부) 직접 변환 — 타임존/로케일 오차 차단
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal >= 0) {
    const frac = rawVal < 1 ? rawVal : (rawVal - Math.floor(rawVal));
    const isZeroTime = (rawVal === 0 && timePatternHint.test(fmtStr));
    const isSerialTime = (rawVal > 0 && rawVal < 1) || (rawVal >= 1 && frac > 0 && timePatternHint.test(fmtStr));
    if (isZeroTime || isSerialTime) {
      const totalMin = Math.round(frac * 1440) % 1440;
      const hh = Math.floor(totalMin / 60);
      const mm = totalMin % 60;
      return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
    }
  }

  // 2) 텍스트/표시 문자열 파싱
  //    - 괄호 라벨("(오전 2차)", "(오후 준비)") 제거 후 범위 종료 시간("~ 오후 1:30", "-오후 1:30")을 분리해 오변환 차단
  const rawStr = (fmtStr || String(rawVal == null ? '' : rawVal)).trim();
  if (!rawStr) return '';

  const noParen = rawStr.replace(/\([^)]*\)/g, ' ').trim();
  const beforeTilde = noParen.split(/[~～–—]/)[0].trim();
  const timePartOnly = beforeTilde
    .replace(/(\d{1,2}\s*(?::\s*\d{1,2}|시(?:\s*\d{1,2})?))\s*-\s*.+$/, '$1')
    .trim();

  const isAm = /(오전|\bam\b)/i.test(timePartOnly);
  const isPm = /(오후|\bpm\b)/i.test(timePartOnly);

  let hour = -1;
  let min = -1;
  const hmMatch = timePartOnly.match(/(\d{1,2})\s*[:시]\s*(\d{1,2})/);
  if (hmMatch) {
    hour = parseInt(hmMatch[1], 10);
    min = parseInt(hmMatch[2], 10);
  } else {
    const hMatch = timePartOnly.match(/(\d{1,2})\s*시/);
    if (hMatch) {
      hour = parseInt(hMatch[1], 10);
      min = 0;
    }
  }

  if (hour >= 0 && min >= 0 && min <= 59) {
    if ((isAm || isPm) && hour >= 1 && hour <= 12) {
      if (isPm && hour < 12) hour += 12;
      else if (isAm && hour === 12) hour = 0;
    }
    if (hour >= 0 && hour <= 23) {
      return `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    }
    return '';
  }

  // 3) 최종 폴백: normalizeTimeStr 결과가 유효한 HH:mm인 경우만 채택
  if (typeof normalizeTimeStr === 'function') {
    const norm = normalizeTimeStr(timePartOnly);
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(norm)) return norm;
  }
  return '';
}

// -------------------------------------------------------------
// 1. 표준 엑셀 양식(.xlsx) 생성 및 다운로드
// -------------------------------------------------------------
function downloadExcelTemplate() {
  if (typeof XLSX === 'undefined') {
    showToast('엑셀 처리 라이브러리를 불러오는 중입니다. 잠시 후 시도해 주세요.');
    return;
  }

  try {
    const wb = XLSX.utils.book_new();
    const cap = Math.min(20, Math.max(1, parseInt(slotCapacity, 10) || 2));
    const hasExistingRoster = Array.isArray(rosterData) && rosterData.length > 0;

    // 1) [봉사자 정보] 시트 구성
    const infoRows = [['순번', '이름', '연락처']];
    if (Array.isArray(membersData) && membersData.length > 0) {
      membersData.forEach((m, idx) => {
        if (!m) return;
        infoRows.push([idx + 1, String(m.name || '').trim(), String(m.phone || '').trim()]);
      });
    } else {
      infoRows.push([1, '김도서 (예시)', '010-1234-5678']);
      infoRows.push([2, '이하늘 (예시)', '010-2345-6789']);
      infoRows.push([3, '박꿈빛 (예시)', '010-3456-7890']);
    }
    const wsInfo = XLSX.utils.aoa_to_sheet(infoRows);
    wsInfo['!cols'] = [{ wch: 8 }, { wch: 18 }, { wch: 22 }];

    // 2) [봉사자 순번] 시트 구성 (N인 가변 열)
    const rosterHeaders = ['순번', '주차', '요일', '시간대'];
    for (let r = 1; r <= cap; r++) {
      rosterHeaders.push(r === 1 ? '봉사위원 1' : (r === 2 ? '봉사위원 2' : `봉사위원 ${r}`));
    }
    const rosterRows = [rosterHeaders];

    const weekLimit = (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
    const opDays = (Array.isArray(operatingDays) && operatingDays.length > 0)
      ? operatingDays
      : ['월', '화', '수', '목', '금'];
    const dayFullNameMap = {
      '월': '월요일',
      '화': '화요일',
      '수': '수요일',
      '목': '목요일',
      '금': '금요일',
      '토': '토요일',
      '일': '일요일'
    };
    const days = opDays
      .map(d => {
        const clean = String(d || '').trim();
        if (!clean) return '';
        const short = clean.slice(0, 1);
        return dayFullNameMap[short] || (clean.endsWith('요일') ? clean : `${clean}요일`);
      })
      .filter(Boolean);

    const slots = Array.isArray(timeSlots) ? timeSlots : [];
    const safeRosters = Array.isArray(rosterData) ? rosterData : [];
    let seqId = 1;

    for (let w = 1; w <= weekLimit; w++) {
      for (let d = 0; d < days.length; d++) {
        const dayShort = days[d].slice(0, 1);
        for (let t = 0; t < slots.length; t++) {
          const slot = slots[t];
          if (!slot) continue;

          const sNorm = normalizeTimeStr(slot.startTime);
          const timeLabel = slot.name ? `${slot.startTime} (${slot.name})` : slot.startTime;
          const rMatch = safeRosters.find(
            r => r &&
              Number(r.week) === Number(w) &&
              String(r.day || '').trim().startsWith(dayShort) &&
              normalizeTimeStr(r.time) === sNorm
          );

          const rowIndex = seqId;
          const rowData = [seqId++, `${w}주차`, days[d], timeLabel];
          for (let r = 1; r <= cap; r++) {
            const workerVal = (
              rMatch
                ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : '')))
                : ''
            ) || '';
            // 기존 순번이 없을 때만 앞 2행에 작성 예시 표시
            const fallbackSample = (!hasExistingRoster && rowIndex <= 2 && r <= 2)
              ? (r === 1 ? '김도서 (예시)' : '이하늘 (예시)')
              : '';
            rowData.push(workerVal || fallbackSample);
          }
          rosterRows.push(rowData);
        }
      }
    }

    const wsRoster = XLSX.utils.aoa_to_sheet(rosterRows);
    const colWidths = [{ wch: 8 }, { wch: 10 }, { wch: 12 }, { wch: 24 }];
    for (let r = 1; r <= cap; r++) colWidths.push({ wch: 18 });
    wsRoster['!cols'] = colWidths;

    XLSX.utils.book_append_sheet(wb, wsInfo, '봉사자 정보');
    XLSX.utils.book_append_sheet(wb, wsRoster, '봉사자 순번');

    const safeOrgFile = String(orgName || '꿈빛도서관').replace(/[\\/:*?"<>|]/g, '_').trim() || '꿈빛도서관';
    const fileName = `${safeOrgFile}_봉사단_표준양식(${cap}인정원_${days.length}요일).xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast(`📥 표준 ${cap}인 정원 엑셀 양식이 다운로드되었습니다.`);
  } catch (err) {
    console.error('downloadExcelTemplate error:', err);
    showToast('⚠️ 엑셀 양식 생성 중 오류가 발생했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'));
  }
}

// -------------------------------------------------------------
// 2. 드래그&드롭 업로드 존 바인딩 (중복 바인딩 방지)
// -------------------------------------------------------------
function initExcelDragAndDrop() {
  const dropZone = document.getElementById('excelDropTarget');
  if (!dropZone || dropZone.dataset.dndBound === '1') return;
  dropZone.dataset.dndBound = '1';

  dropZone.addEventListener('dragover', function (e) {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.add('border-amber-600', 'bg-amber-100/60');
  });

  dropZone.addEventListener('dragleave', function (e) {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('border-amber-600', 'bg-amber-100/60');
  });

  dropZone.addEventListener('drop', function (e) {
    e.preventDefault();
    e.stopPropagation();
    dropZone.classList.remove('border-amber-600', 'bg-amber-100/60');

    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      processExcelFile(files[0]);
      const fileInput = document.getElementById('excelFileInput');
      if (fileInput) fileInput.value = '';
    }
  });
}

// -------------------------------------------------------------
// 3. 파일 선택 핸들러 (동일 파일 재업로드 허용: input.value 초기화)
// -------------------------------------------------------------
function handleExcelUpload(input) {
  if (!input || !input.files || input.files.length === 0) return;
  const file = input.files[0];
  try {
    processExcelFile(file);
  } finally {
    // 같은 파일을 수정 후 다시 선택해도 onchange가 정상 발생하도록 초기화
    input.value = '';
  }
}

// -------------------------------------------------------------
// 4. 엑셀 파일 파싱 및 로컬 캐시·구글 시트 일괄 적재
//    (raw: false 표시값 보호 + raw: true 시간 소수 안전망 + 서버 확정 후 반영)
// -------------------------------------------------------------
function processExcelFile(file) {
  if (!file) return;

  if (typeof XLSX === 'undefined') {
    showToast('엑셀 처리 라이브러리를 불러오는 중입니다.');
    return;
  }

  const lowerName = String(file.name || '').toLowerCase();
  if (!lowerName.endsWith('.xlsx') && !lowerName.endsWith('.xls')) {
    showToast('⚠️ 지원 규격(.xlsx, .xls) 엑셀 파일만 업로드해 주세요.');
    return;
  }

  if (isExcelUploading) {
    showToast('⏳ 이전 엑셀 파일을 처리 중입니다. 잠시만 기다려 주세요.');
    return;
  }

  isExcelUploading = true;
  const reader = new FileReader();

  reader.onerror = function () {
    isExcelUploading = false;
    showToast('⚠️ 파일을 읽는 중 오류가 발생했습니다.');
  };

  reader.onabort = function () {
    isExcelUploading = false;
  };

  reader.onload = function (e) {
    let asyncSyncStarted = false;
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });

      const sheetNames = workbook.SheetNames || [];
      if (sheetNames.length === 0) {
        showToast('⚠️ 엑셀 파일 안에 시트가 존재하지 않습니다.');
        return;
      }

      const rosterSheetName = sheetNames.find(n => n.includes('순번') || n.includes('배정'))
        || (sheetNames.length > 1 ? sheetNames[1] : null);
      const infoSheetName = sheetNames.find(n => n.includes('정보') || n.includes('명부'))
        || (sheetNames[0] !== rosterSheetName ? sheetNames[0] : null);

      let parsedMemberCount = 0;
      let parsedRosterCount = 0;
      const newMembers = [];
      const newRoster = [];
      let detectedCap = 0;

      // 1) [봉사자 정보] 시트 파싱 (raw: false로 서식 지정된 연락처 앞자리 0 보존)
      if (infoSheetName && workbook.Sheets[infoSheetName]) {
        const infoRows = XLSX.utils.sheet_to_json(workbook.Sheets[infoSheetName], {
          header: 1,
          raw: false,
          defval: ''
        });
        if (infoRows && infoRows.length > 1) {
          const infoHeader = infoRows[0] || [];
          let nameCol = 1;
          let phoneCol = 2;
          infoHeader.forEach((h, idx) => {
            const hStr = String(h || '').trim();
            if (hStr.includes('이름') || hStr.includes('성함')) nameCol = idx;
            else if (hStr.includes('연락처') || hStr.includes('전화') || hStr.includes('휴대') || hStr.includes('핸드폰')) phoneCol = idx;
          });

          for (let i = 1; i < infoRows.length; i++) {
            const row = infoRows[i];
            if (!row || row.length === 0) continue;
            const name = String(row[nameCol] || '').trim();
            const phone = String(row[phoneCol] || '').trim();
            if (name && !name.includes('예시')) {
              newMembers.push({ id: newMembers.length + 1, name, phone });
            }
          }
          parsedMemberCount = newMembers.length;
        }
      }

      // 2) [봉사자 순번] 시트 파싱 (raw: false 표시 문자열 + raw: true 시간 소수 안전망 병행)
      if (rosterSheetName && workbook.Sheets[rosterSheetName]) {
        const rosterSheet = workbook.Sheets[rosterSheetName];
        const rosterRows = XLSX.utils.sheet_to_json(rosterSheet, {
          header: 1,
          raw: false,
          defval: ''
        });
        const rosterRawRows = XLSX.utils.sheet_to_json(rosterSheet, {
          header: 1,
          raw: true,
          defval: ''
        });

        if (rosterRows && rosterRows.length > 1) {
          const header = rosterRows[0] || [];
          let weekCol = 1;
          let dayCol = 2;
          let timeCol = 3;
          const workerColMap = [];

          header.forEach((h, idx) => {
            const hStr = String(h || '').trim();
            if (hStr.includes('주차') || hStr.includes('주')) weekCol = idx;
            if (hStr.includes('요일') || hStr.includes('일자')) dayCol = idx;
            if (hStr.includes('시간')) timeCol = idx;

            const matchRole = hStr.match(/봉사위원\s*(\d+)/) || hStr.match(/봉사자\s*(\d+)/);
            if (matchRole) {
              workerColMap.push({ roleIdx: parseInt(matchRole[1], 10), colIdx: idx });
            } else if (hStr.includes('(정)')) {
              workerColMap.push({ roleIdx: 1, colIdx: idx });
            } else if (hStr.includes('(부)')) {
              workerColMap.push({ roleIdx: 2, colIdx: idx });
            }
          });

          // 인식된 봉사위원 열이 없으면 기본 4, 5번 열(E, F열) 사용
          if (workerColMap.length === 0) {
            workerColMap.push({ roleIdx: 1, colIdx: 4 });
            workerColMap.push({ roleIdx: 2, colIdx: 5 });
          }

          detectedCap = workerColMap.length > 0
            ? Math.min(20, Math.max(...workerColMap.map(w => w.roleIdx)))
            : 0;

          for (let i = 1; i < rosterRows.length; i++) {
            const row = rosterRows[i];
            const rawRow = rosterRawRows[i] || [];
            if (!row || row.length === 0) continue;

            const weekStr = String(row[weekCol] || rawRow[weekCol] || '').trim();
            const weekMatch = weekStr.match(/\d+/);
            const w = weekMatch ? Math.max(1, parseInt(weekMatch[0], 10) || 1) : 1;

            const dayRaw = String(row[dayCol] || rawRow[dayCol] || '').trim();
            const dayMatch = dayRaw.match(/[월화수목금토일]/);
            const d = dayMatch ? `${dayMatch[0]}요일` : (dayRaw || '월요일');

            const t = _parseExcelTimeValue(row[timeCol], rawRow[timeCol]);

            if (t) {
              const rObj = { id: newRoster.length + 1, week: w, day: d, time: t };
              workerColMap.forEach(wc => {
                let val = String(row[wc.colIdx] || '').trim();
                if (val.includes('예시') || val === '공석') val = '';
                rObj[`name${wc.roleIdx}`] = val;
                if (wc.roleIdx === 1) rObj.name1 = val;
                if (wc.roleIdx === 2) rObj.name2 = val;
              });
              newRoster.push(rObj);
            }
          }

          parsedRosterCount = newRoster.length;
        }
      }

      if (parsedMemberCount === 0 && parsedRosterCount === 0) {
        showToast('⚠️ 반영할 수 있는 명부나 순번 데이터가 없습니다. 양식 헤더와 시간(HH:mm) 형식을 확인해 주세요.');
        return;
      }

      const prevCap = Math.min(20, Math.max(1, parseInt(slotCapacity, 10) || 2));
      const nextCap = (parsedRosterCount > 0 && detectedCap > prevCap)
        ? Math.min(20, detectedCap)
        : prevCap;
      const nextMembers = (parsedMemberCount > 0)
        ? newMembers
        : (Array.isArray(membersData) ? membersData : []);
      const nextRoster = (parsedRosterCount > 0)
        ? newRoster
        : (Array.isArray(rosterData) ? rosterData : []);

      // 업로드 시점 데이터 스냅샷 (비동기 전송 중 참조 오염 차단)
      const snapshotMembers = nextMembers.map(m => Object.assign({}, m));
      const snapshotRoster = nextRoster.map(r => Object.assign({}, r));

      const applyConfirmedExcelState = (confirmedCap) => {
        const safeCap = Math.min(20, Math.max(1, parseInt(confirmedCap, 10) || nextCap));
        if (parsedMemberCount > 0) {
          membersData = snapshotMembers;
          safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
        }
        if (parsedRosterCount > 0) {
          rosterData = snapshotRoster;
          safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
        }
        if (safeCap !== prevCap || parsedRosterCount > 0) {
          slotCapacity = safeCap;
          safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
          const capInput = document.getElementById('cfgSlotCapacityInput');
          if (capInput) capInput.value = String(slotCapacity);
        }
        if (typeof renderAllViews === 'function') renderAllViews();
      };

      const reqGasUrl = _getActiveExcelGasUrl();

      // 시트 미연동 로컬 모드: 즉시 반영
      if (!reqGasUrl) {
        applyConfirmedExcelState(nextCap);
        showToast(`✓ 엑셀 적재 완료(로컬): 명부 ${parsedMemberCount}명, 순번 ${parsedRosterCount}개 슬롯 적용`);
        return;
      }

      if (typeof syncExcelBatchToGas !== 'function') {
        showToast('⚠️ 동기화 모듈이 준비되지 않아 엑셀을 시트에 반영하지 못했습니다. 페이지를 새로고침해 주세요.');
        return;
      }

      // 연동 모드: 서버 성공 응답(res.ok) 확인 후에만 전역 상태·캐시 반영 (AUTH_REQUIRED·실패 시 기존 상태 보존)
      const uploadSeq = (window._excelUploadSeq = (window._excelUploadSeq || 0) + 1);
      let syncPromise = null;
      try {
        // api-gas-sync.js의 syncExcelBatchToGas()가 payload 생성 시 전역 slotCapacity를 동기적으로 참조
        slotCapacity = nextCap;
        syncPromise = syncExcelBatchToGas(snapshotMembers, snapshotRoster);
      } finally {
        slotCapacity = prevCap;
      }

      if (!syncPromise || typeof syncPromise.then !== 'function') {
        showToast('⚠️ 엑셀 시트 동기화 요청을 시작하지 못했습니다. 기존 데이터는 유지됩니다.');
        return;
      }

      asyncSyncStarted = true;
      syncPromise.then(res => {
        if (!_isSameExcelGasUrl(_getActiveExcelGasUrl(), reqGasUrl) || uploadSeq !== window._excelUploadSeq) {
          return;
        }

        if (res && res.ok) {
          const confirmedCap = (res.data && res.data.slotCapacity)
            ? Math.min(20, Math.max(1, parseInt(res.data.slotCapacity, 10) || nextCap))
            : nextCap;
          applyConfirmedExcelState(confirmedCap);
          showToast(`🟢 엑셀 적재 완료: 명부 ${parsedMemberCount}명, 순번 ${parsedRosterCount}개 슬롯이 구글 시트에 반영되었습니다.`);
          return;
        }

        // 영구 거부(AUTH_REQUIRED, LOCK_BUSY 등)는 syncExcelBatchToGas()/handleAdminAuthExpired()가 안내하며 로컬 데이터는 보존됨
        if (res && res.networkError) {
          showToast('⚠️ 통신 오류로 엑셀 반영 여부를 확인하지 못했습니다. 시트 상태를 다시 조회합니다.');
          if (typeof fetchGasData === 'function') fetchGasData(true);
        }
      }).catch(err => {
        console.error('processExcelFile sync error:', err);
        if (!_isSameExcelGasUrl(_getActiveExcelGasUrl(), reqGasUrl) || uploadSeq !== window._excelUploadSeq) {
          return;
        }
        showToast('⚠️ 엑셀 시트 동기화 중 오류가 발생했습니다. 기존 데이터는 유지됩니다.');
      }).finally(() => {
        isExcelUploading = false;
      });
    } catch (err) {
      console.error('processExcelFile error:', err);
      showToast('⚠️ 엑셀 파일 형식을 확인해 주세요: ' + (err && err.message ? err.message : '파싱 오류'));
    } finally {
      if (!asyncSyncStarted) {
        isExcelUploading = false;
      }
    }
  };

  try {
    reader.readAsArrayBuffer(file);
  } catch (readErr) {
    isExcelUploading = false;
    console.error('readAsArrayBuffer error:', readErr);
    showToast('⚠️ 파일을 읽는 중 오류가 발생했습니다.');
  }
}
