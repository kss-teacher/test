/* ==============================================================================
 * 꿈빛 (Ggumbit) - 도서관 봉사인력 자원관리 시스템
 * File: js/excel-io.js
 * Description: SheetJS 기반 엑셀 표준양식 다운로드 및 드래그&드롭 업로드/파싱 전담 모듈
 * Dependencies: XLSX (SheetJS CDN), GGUMBIT_CONFIG, state-utils.js, api-gas.js
 * ============================================================================== */

/**
 * 현재 도서관 운영 설정(정원, 운영 요일, 주기, 시간대)에 맞춘
 * 표준 엑셀 양식(.xlsx)을 생성하여 다운로드합니다.
 * - 시트 1: [봉사자 정보] (순번, 이름, 연락처)
 * - 시트 2: [봉사자 순번] (순번, 주차, 요일, 시간대, 봉사위원 1..N)
 */
function downloadExcelTemplate() {
  try {
    if (typeof XLSX === 'undefined') {
      showToast('엑셀 처리 라이브러리를 불러오는 중입니다. 잠시 후 시도해 주세요.');
      return// =============================================================
// [엑셀 표준 양식 다운로드 및 드래그&드롭 일괄 업로드 엔진]
// 의존성: XLSX(SheetJS), js/state-utils.js, js/api-gas.js, js/app.js
// =============================================================

// 1. 표준 엑셀 양식(.xlsx) 생성 및 다운로드
function downloadExcelTemplate() {
  if (typeof XLSX === 'undefined') {
    showToast('엑셀 처리 라이브러리를 불러오는 중입니다. 잠시 후 시도해 주세요.');
    return;
  }

  try {
    const wb = XLSX.utils.book_new();
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);
    const hasExistingRoster = Array.isArray(rosterData) && rosterData.length > 0;

    // [봉사자 정보] 시트
    const infoRows = [['순번', '이름', '연락처']];
    if (Array.isArray(membersData) && membersData.length > 0) {
      membersData.forEach((m, idx) => {
        infoRows.push([idx + 1, m.name || '', m.phone || '']);
      });
    } else {
      infoRows.push([1, '김도서 (예시)', '010-1234-5678']);
      infoRows.push([2, '이하늘 (예시)', '010-2345-6789']);
      infoRows.push([3, '박꿈빛 (예시)', '010-3456-7890']);
    }
    const wsInfo = XLSX.utils.aoa_to_sheet(infoRows);
    wsInfo['!cols'] = [{ wch: 8 }, { wch: 18 }, { wch: 22 }];

    // [봉사자 순번] 시트 (N인 가변 열)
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
      '월': '월요일', '화': '화요일', '수': '수요일', '목': '목요일',
      '금': '금요일', '토': '토요일', '일': '일요일'
    };
    const days = opDays.map(d => dayFullNameMap[d] || `${d}요일`);
    const slots = Array.isArray(timeSlots) ? timeSlots : [];
    let seqId = 1;

    for (let w = 1; w <= weekLimit; w++) {
      for (let d = 0; d < days.length; d++) {
        const dayShort = days[d].slice(0, 1);
        for (let t = 0; t < slots.length; t++) {
          const slot = slots[t];
          const sNorm = normalizeTimeStr(slot.startTime);
          const timeLabel = slot.name ? `${slot.startTime} (${slot.name})` : slot.startTime;
          const rMatch = (rosterData || []).find(
            r => r && r.week === w && String(r.day || '').startsWith(dayShort) && normalizeTimeStr(r.time) === sNorm
          );

          const rowIndex = seqId;
          const rowData = [seqId++, `${w}주차`, days[d], timeLabel];
          for (let r = 1; r <= cap; r++) {
            const workerVal = (rMatch ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : ''))) : '') || '';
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

    const fileName = `${orgName || '꿈빛도서관'}_봉사단_표준양식(${cap}인정원_${days.length}요일).xlsx`;
    XLSX.writeFile(wb, fileName);
    showToast(`📥 표준 ${cap}인 정원 엑셀 양식이 다운로드되었습니다.`);
  } catch (err) {
    showToast('⚠️ 엑셀 양식 생성 중 오류가 발생했습니다: ' + err.message);
  }
}

// 2. 드래그&드롭 업로드 존 바인딩 (중복 바인딩 방지)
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

// 3. 파일 선택 핸들러 (동일 파일 재업로드 허용: input.value 초기화)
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

// 4. 엑셀 파일 파싱 및 로컬 캐시·구글 시트 일괄 적재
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

  const reader = new FileReader();
  reader.onerror = function () {
    showToast('⚠️ 파일을 읽는 중 오류가 발생했습니다.');
  };

  reader.onload = function (e) {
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

      // 1) [봉사자 정보] 시트 파싱
      if (infoSheetName && workbook.Sheets[infoSheetName]) {
        const infoRows = XLSX.utils.sheet_to_json(workbook.Sheets[infoSheetName], { header: 1 });
        if (infoRows && infoRows.length > 1) {
          const infoHeader = infoRows[0] || [];
          let nameCol = 1;
          let phoneCol = 2;
          infoHeader.forEach((h, idx) => {
            const hStr = String(h || '').trim();
            if (hStr.includes('이름') || hStr.includes('성함')) nameCol = idx;
            else if (hStr.includes('연락처') || hStr.includes('전화')) phoneCol = idx;
          });

          const newMembers = [];
          for (let i = 1; i < infoRows.length; i++) {
            const row = infoRows[i];
            if (!row || row.length === 0) continue;
            const name = String(row[nameCol] || '').trim();
            const phone = String(row[phoneCol] || '').trim();
            if (name && !name.includes('예시')) {
              newMembers.push({ id: newMembers.length + 1, name, phone });
            }
          }
          if (newMembers.length > 0) {
            membersData = newMembers;
            safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
            parsedMemberCount = newMembers.length;
          }
        }
      }

      // 2) [봉사자 순번] 시트 파싱 (N인 가변 열)
      if (rosterSheetName && workbook.Sheets[rosterSheetName]) {
        const rosterRows = XLSX.utils.sheet_to_json(workbook.Sheets[rosterSheetName], { header: 1 });
        if (rosterRows && rosterRows.length > 1) {
          const header = rosterRows[0] || [];
          let weekCol = 1, dayCol = 2, timeCol = 3;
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

          if (workerColMap.length === 0) {
            workerColMap.push({ roleIdx: 1, colIdx: 4 });
            workerColMap.push({ roleIdx: 2, colIdx: 5 });
          }

          const detectedCap = workerColMap.length > 0
            ? Math.max(...workerColMap.map(w => w.roleIdx))
            : 0;
          if (detectedCap > slotCapacity) {
            slotCapacity = detectedCap;
            safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
            const capInput = document.getElementById('cfgSlotCapacityInput');
            if (capInput) capInput.value = slotCapacity;
          }

          const newRoster = [];
          for (let i = 1; i < rosterRows.length; i++) {
            const row = rosterRows[i];
            if (!row || row.length === 0) continue;

            const weekMatch = String(row[weekCol] || '').match(/\d+/);
            const w = weekMatch ? parseInt(weekMatch[0], 10) : 1;

            const dayRaw = String(row[dayCol] || '').trim();
            const dayMatch = dayRaw.match(/[월화수목금토일]/);
            const d = dayMatch ? `${dayMatch[0]}요일` : (dayRaw || '월요일');

            const timeRaw = String(row[timeCol] || '').trim();
            const t = normalizeTimeStr(timeRaw);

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

          if (newRoster.length > 0) {
            rosterData = newRoster;
            safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
            parsedRosterCount = newRoster.length;
          }
        }
      }

      if (parsedMemberCount === 0 && parsedRosterCount === 0) {
        showToast('⚠️ 반영할 수 있는 명부나 순번 데이터가 없습니다. 양식 헤더를 확인해 주세요.');
        return;
      }

      if (typeof renderAllViews === 'function') renderAllViews();
      showToast(`✓ 엑셀 적재 완료: 명부 ${parsedMemberCount}명, 순번 ${parsedRosterCount}개 슬롯 적용`);
      if (typeof syncExcelBatchToGas === 'function') syncExcelBatchToGas(membersData, rosterData);
    } catch (err) {
      showToast('⚠️ 엑셀 파일 형식을 확인해 주세요: ' + err.message);
    }
  };
  reader.readAsArrayBuffer(file);
};
    }

    const wb = XLSX.utils.book_new();
    const cap = Math.max(1, parseInt(slotCapacity, 10) || 2);

    // 1. [봉사자 정보] 탭 구성
    const infoHeaders = ['순번', '이름', '연락처'];
    const infoRows = [infoHeaders];

    if (Array.isArray(membersData) && membersData.length > 0) {
      membersData.forEach((m, idx) => {
        infoRows.push([idx + 1, m.name || '', m.phone || '']);
      });
    } else {
      infoRows.push([1, '김도서 (예시)', '010-1234-5678']);
      infoRows.push([2, '이하늘 (예시)', '010-2345-6789']);
      infoRows.push([3, '박꿈빛 (예시)', '010-3456-7890']);
    }

    const wsInfo = XLSX.utils.aoa_to_sheet(infoRows);
    wsInfo['!cols'] = [{ wch: 8 }, { wch: 18 }, { wch: 22 }];

    // 2. [봉사자 순번] 탭 구성 (N인 가변 정원 반영)
    const rosterHeaders = ['순번', '주차', '요일', '시간대'];
    for (let r = 1; r <= cap; r++) {
      rosterHeaders.push(r === 1 ? '봉사위원 1' : (r === 2 ? '봉사위원 2' : `봉사위원 ${r}`));
    }
    const rosterRows = [rosterHeaders];

    const weekLimit = (cycleType === '1주') ? 1 : ((cycleType === '1달') ? 4 : 2);
    const defaultDays = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DEFAULT_OPERATING_DAYS)
      ? GGUMBIT_CONFIG.DEFAULT_OPERATING_DAYS
      : ['월', '화', '수', '목', '금'];
    const opDays = (Array.isArray(operatingDays) && operatingDays.length > 0) ? operatingDays : defaultDays;

    const dayFullNameMap = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DAY_FULL_NAME_MAP)
      ? GGUMBIT_CONFIG.DAY_FULL_NAME_MAP
      : { '월': '월요일', '화': '화요일', '수': '수요일', '목': '목요일', '금': '금요일', '토': '토요일', '일': '일요일' };

    const days = opDays.map(d => dayFullNameMap[d] || `${d}요일`);
    let seqId = 1;

    for (let w = 1; w <= weekLimit; w++) {
      for (let d = 0; d < days.length; d++) {
        for (let t = 0; t < timeSlots.length; t++) {
          const slot = timeSlots[t];
          const sNorm = normalizeTimeStr(slot.startTime);
          const timeLabel = slot.name ? `${slot.startTime} (${slot.name})` : slot.startTime;
          const rMatch = (rosterData || []).find(
            r => r.week === w && r.day.startsWith(days[d].slice(0, 1)) && normalizeTimeStr(r.time) === sNorm
          );

          const rowData = [seqId++, `${w}주차`, days[d], timeLabel];
          for (let r = 1; r <= cap; r++) {
            const workerVal = (
              rMatch
                ? (rMatch[`name${r}`] || (r === 1 ? rMatch.name1 : (r === 2 ? rMatch.name2 : '')))
                : ''
            ) || '';
            const fallbackSample = (seqId <= 3 && r <= 2) ? (r === 1 ? '김도서 (예시)' : '이하늘 (예시)') : '';
            rowData.push(workerVal || fallbackSample);
          }
          rosterRows.push(rowData);
        }
      }
    }

    const wsRoster = XLSX.utils.aoa_to_sheet(rosterRows);
    const colWidths = [{ wch: 8 }, { wch: 10 }, { wch: 12 }, { wch: 24 }];
    for (let r = 1; r <= cap; r++) {
      colWidths.push({ wch: 18 });
    }
    wsRoster['!cols'] = colWidths;

    XLSX.utils.book_append_sheet(wb, wsInfo, '봉사자 정보');
    XLSX.utils.book_append_sheet(wb, wsRoster, '봉사자 순번');

    const defaultOrg = (typeof GGUMBIT_CONFIG !== 'undefined' && GGUMBIT_CONFIG.DEFAULT_ORG_NAME)
      ? GGUMBIT_CONFIG.DEFAULT_ORG_NAME
      : '꿈빛도서관';
    const fileName = `${orgName || defaultOrg}_봉사단_표준양식(${cap}인정원_${days.length}요일).xlsx`;

    XLSX.writeFile(wb, fileName);
    showToast(`📥 표준 ${cap}인 정원 엑셀 양식이 다운로드되었습니다.`);
  } catch (err) {
    showToast('⚠️ 엑셀 양식 생성 중 오류가 발생했습니다: ' + (err && err.message ? err.message : '알 수 없는 오류'));
  }
}

/**
 * 관리자 설정 화면의 엑셀 드래그 앤 드롭 영역(#excelDropTarget)에
 * dragover / dragleave / drop 이벤트를 바인딩합니다.
 */
function initExcelDragAndDrop() {
  const dropZone = document.getElementById('excelDropTarget');
  if (!dropZone) return;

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
    }
  });
}

/**
 * 파일 선택 입력창(<input type="file">)의 onchange 핸들러입니다.
 * @param {HTMLInputElement} input - 파일 입력 요소
 */
function handleExcelUpload(input) {
  if (input && input.files && input.files.length > 0) {
    processExcelFile(input.files[0]);
    // 동일한 파일을 수정 후 다시 업로드할 때도 onchange가 동작하도록 값 초기화
    input.value = '';
  }
}

/**
 * 업로드된 엑셀 파일(.xlsx / .xls)을 파싱하여 봉사자 명부와 순번표를 갱신하고,
 * 로컬 캐시 저장 및 구글 시트 일괄 동기화를 수행합니다.
 * @param {File} file - 사용자가 선택하거나 드롭한 엑셀 파일 객체
 */
function processExcelFile(file) {
  if (!file) return;

  if (typeof XLSX === 'undefined') {
    showToast('엑셀 처리 라이브러리를 불러오는 중입니다.');
    return;
  }

  const reader = new FileReader();

  reader.onerror = function () {
    showToast('⚠️ 파일을 읽는 중 오류가 발생했습니다. 다시 시도해 주세요.');
  };

  reader.onload = function (e) {
    try {
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, { type: 'array' });

      const sheetNames = workbook.SheetNames || [];
      const infoSheetName = sheetNames.find(n => n.includes('정보') || n.includes('명부')) || sheetNames[0];
      const rosterSheetName = sheetNames.find(n => n.includes('순번') || n.includes('배정'))
        || (sheetNames.length > 1 ? sheetNames[1] : null);

      let parsedMemberCount = 0;
      let parsedRosterCount = 0;

      // 1. [봉사자 정보] 시트 파싱
      if (infoSheetName && workbook.Sheets[infoSheetName]) {
        const infoRows = XLSX.utils.sheet_to_json(workbook.Sheets[infoSheetName], { header: 1 });
        if (infoRows && infoRows.length > 1) {
          const newMembers = [];
          for (let i = 1; i < infoRows.length; i++) {
            const row = infoRows[i];
            if (!row || row.length === 0) continue;

            const name = String(row[1] || '').trim();
            const phone = String(row[2] || '').trim();
            if (name && !name.includes('예시')) {
              newMembers.push({ id: newMembers.length + 1, name, phone });
            }
          }
          if (newMembers.length > 0) {
            membersData = newMembers;
            safeStorage.setItem('lib_cache_members', JSON.stringify(membersData));
            parsedMemberCount = newMembers.length;
          }
        }
      }

      // 2. [봉사자 순번] 시트 파싱 (N인 가변 열 자동 감지)
      if (rosterSheetName && workbook.Sheets[rosterSheetName]) {
        const rosterRows = XLSX.utils.sheet_to_json(workbook.Sheets[rosterSheetName], { header: 1 });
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

          // 엑셀에 더 많은 인원 열이 있으면 슬롯 정원(slotCapacity) 자동 확장
          const detectedCap = Math.max(...workerColMap.map(w => w.roleIdx));
          if (detectedCap > slotCapacity) {
            slotCapacity = detectedCap;
            safeStorage.setItem('lib_slot_capacity', String(slotCapacity));
            const capInput = document.getElementById('cfgSlotCapacityInput');
            if (capInput) capInput.value = slotCapacity;
          }

          const newRoster = [];
          for (let i = 1; i < rosterRows.length; i++) {
            const row = rosterRows[i];
            if (!row || row.length === 0) continue;

            const weekMatch = String(row[weekCol] || '').match(/\d+/);
            const w = weekMatch ? parseInt(weekMatch[0], 10) : 1;

            const dayRaw = String(row[dayCol] || '').trim();
            const dayMatch = dayRaw.match(/[월화수목금토일]/);
            const d = dayMatch ? `${dayMatch[0]}요일` : (dayRaw || '월요일');

            const timeRaw = String(row[timeCol] || '').trim();
            const t = normalizeTimeStr(timeRaw);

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

          if (newRoster.length > 0) {
            rosterData = newRoster;
            safeStorage.setItem('lib_cache_roster', JSON.stringify(rosterData));
            parsedRosterCount = newRoster.length;
          }
        }
      }

      if (typeof renderAllViews === 'function') renderAllViews();
      showToast(`✓ 엑셀 적재 완료: 명부 ${parsedMemberCount}명, 순번 ${parsedRosterCount}개 슬롯 적용`);

      if (typeof syncExcelBatchToGas === 'function') {
        syncExcelBatchToGas(membersData, rosterData);
      }
    } catch (err) {
      showToast('⚠️ 엑셀 파일 형식을 확인해 주세요: ' + (err && err.message ? err.message : '파싱 오류'));
    }
  };

  reader.readAsArrayBuffer(file);
}
