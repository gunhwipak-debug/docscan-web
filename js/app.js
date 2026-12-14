(function () {
  'use strict';

  const video = document.getElementById('video');
  const overlay = document.getElementById('overlay');
  const overlayCtx = overlay.getContext('2d');
  const flashEl = document.getElementById('flash');
  const hintBanner = document.getElementById('hintBanner');
  const toastEl = document.getElementById('toast');
  const cvStatus = document.getElementById('cvStatus');
  const resPill = document.getElementById('resPill');
  const clearBtn = document.getElementById('clearBtn');
  const thumbStrip = document.getElementById('thumbStrip');
  const shutterBtn = document.getElementById('shutterBtn');
  const continuousBtn = document.getElementById('continuousBtn');
  const autoBtn = document.getElementById('autoBtn');
  const hqBtn = document.getElementById('hqBtn');
  const ocrBtn = document.getElementById('ocrBtn');
  const splitBookBtn = document.getElementById('splitBookBtn');
  const importBtn = document.getElementById('importBtn');
  const fileInput = document.getElementById('fileInput');
  const saveBtn = document.getElementById('saveBtn');
  const cameraFallback = document.getElementById('cameraFallback');
  const fallbackReason = document.getElementById('fallbackReason');
  const retryCameraBtn = document.getElementById('retryCameraBtn');
  const fallbackFileBtn = document.getElementById('fallbackFileBtn');

  const readyShareBar = document.getElementById('readyShareBar');
  const readyShareText = document.getElementById('readyShareText');
  const readyShareBtn = document.getElementById('readyShareBtn');
  const readyShareCloseBtn = document.getElementById('readyShareCloseBtn');

  const editorModal = document.getElementById('editorModal');
  const editorCanvas = document.getElementById('editorCanvas');
  const editorCtx = editorCanvas.getContext('2d');
  const editorCancelBtn = document.getElementById('editorCancelBtn');
  const editorConfirmBtn = document.getElementById('editorConfirmBtn');

  const workCanvas = document.createElement('canvas');
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });

  const state = {
    cvReady: false,
    cameraReady: false,
    filterMode: 'document', // original | document | color | bw
    exportFormat: 'pdf',    // pdf | jpg
    highQuality: true,      // 기본 ON: maxOutputDim 3600 + JPEG 0.94 (표준: 2000 + 0.86)
    ocrEnabled: false,      // PDF 저장 시 온디바이스 한·영 OCR 포함 여부
    continuous: true,       // 기본 ON: 찍자마자 보정해 보관함에 추가
    autoCapture: true,      // 기본 ON: 문서에 비추고 멈추면 자동 무음 촬영
    splitBook: false,       // 책 양면 2페이지 자동 분할
    capturing: false,
    saving: false,
    lastAutoCaptureAt: 0,
    lastSharpness: 0,
    pages: [],              // [{ id, blob, thumbUrl, width, height }]
    pendingShareFiles: null,
    tracker: new window.DocScanEngine.CornerTracker({
      alpha: 0.35,
      stableThresholdRatio: 0.015,
      stableFramesRequired: 10,
      missLimit: 5,
    }),
    editSourceCanvas: null,
    editCorners: null,
    editDragIndex: -1,
    editTransform: { scale: 1, offX: 0, offY: 0 },
  };

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2500);
  }

  function formatDateStamp() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}${m}${day}`;
  }

  function formatTimeStamp() {
    const d = new Date();
    return (
      String(d.getHours()).padStart(2, '0') +
      String(d.getMinutes()).padStart(2, '0') +
      String(d.getSeconds()).padStart(2, '0')
    );
  }

  function triggerSilentFeedback() {
    flashEl.classList.add('active');
    requestAnimationFrame(() => {
      setTimeout(() => flashEl.classList.remove('active'), 40);
    });
    if (navigator.vibrate) {
      try { navigator.vibrate(20); } catch (_) {}
    }
  }

  function updateSaveUi() {
    const count = state.pages.length;
    saveBtn.disabled = count === 0 || state.saving;
    if (!state.saving) {
      saveBtn.textContent = count > 0 ? `저장 (${count})` : '저장';
    }
    clearBtn.style.display = count > 0 ? '' : 'none';
    renderThumbStrip();
  }

  function renderThumbStrip() {
    if (state.pages.length === 0) {
      thumbStrip.style.display = 'none';
      thumbStrip.innerHTML = '';
      return;
    }
    thumbStrip.style.display = 'flex';
    thumbStrip.innerHTML = '';
    state.pages.forEach((p, idx) => {
      const item = document.createElement('div');
      item.className = 'thumb-item';

      const img = document.createElement('img');
      img.src = p.thumbUrl;
      img.alt = `페이지 ${idx + 1}`;
      item.appendChild(img);

      const num = document.createElement('span');
      num.className = 'thumb-num';
      num.textContent = String(idx + 1);
      item.appendChild(num);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'thumb-del';
      del.setAttribute('aria-label', `${idx + 1}쪽 삭제`);
      del.textContent = '×';
      del.addEventListener('click', async () => {
        await window.DocScanStore.deletePage(p.id);
        URL.revokeObjectURL(p.thumbUrl);
        state.pages = state.pages.filter((x) => x.id !== p.id);
        updateSaveUi();
      });
      item.appendChild(del);
      thumbStrip.appendChild(item);
    });
    thumbStrip.scrollLeft = thumbStrip.scrollWidth;
  }

  async function restoreStoredPages() {
    try {
      const items = await window.DocScanStore.listPages();
      state.pages = items.map((it) => ({
        ...it,
        thumbUrl: URL.createObjectURL(it.blob),
      }));
      updateSaveUi();
    } catch (_) {}
  }

  function canvasToJpegBlob(canvas, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('JPEG 변환 실패'));
        },
        'image/jpeg',
        quality || 0.88
      );
    });
  }

  function splitCanvasSpread(canvas) {
    const w = canvas.width;
    const h = canvas.height;
    const mid = Math.floor(w / 2);
    const trim = Math.max(2, Math.round(w * 0.005));

    const left = document.createElement('canvas');
    left.width = Math.max(100, mid - trim);
    left.height = h;
    left.getContext('2d').drawImage(canvas, 0, 0, left.width, h, 0, 0, left.width, h);

    const right = document.createElement('canvas');
    const rx = Math.min(w - 100, mid + trim);
    right.width = w - rx;
    right.height = h;
    right.getContext('2d').drawImage(canvas, rx, 0, right.width, h, 0, 0, right.width, h);

    return [left, right];
  }

  async function processScanToBlobs(sourceCanvas, corners, filterMode) {
    let outCanvas = sourceCanvas;
    const maxOutputDim = state.highQuality ? 3600 : 2000;
    const jpegQuality = state.highQuality ? 0.94 : 0.86;

    if (state.cvReady && typeof cv !== 'undefined') {
      const srcMat = cv.imread(sourceCanvas);
      let warped = null;
      let enhanced = null;
      try {
        const useCorners =
          corners && corners.length === 4
            ? corners
            : [
                { x: 0, y: 0 },
                { x: sourceCanvas.width - 1, y: 0 },
                { x: sourceCanvas.width - 1, y: sourceCanvas.height - 1 },
                { x: 0, y: sourceCanvas.height - 1 },
              ];
        warped = window.DocScanEngine.warpFromMat(cv, srcMat, useCorners, { maxOutputDim });
        enhanced = window.DocScanEngine.enhanceMat(cv, warped, filterMode);

        outCanvas = document.createElement('canvas');
        outCanvas.width = enhanced.cols;
        outCanvas.height = enhanced.rows;
        cv.imshow(outCanvas, enhanced);
      } finally {
        srcMat.delete();
        if (warped) warped.delete();
        if (enhanced) enhanced.delete();
      }
    }

    const canvases = state.splitBook ? splitCanvasSpread(outCanvas) : [outCanvas];
    const results = [];
    for (const c of canvases) {
      const blob = await canvasToJpegBlob(c, jpegQuality);
      results.push({ blob, width: c.width, height: c.height });
    }
    return results;
  }

  async function addScannedCanvas(sourceCanvas, corners, filterMode) {
    const outputs = await processScanToBlobs(sourceCanvas, corners, filterMode);
    for (const out of outputs) {
      const saved = await window.DocScanStore.addPage(out.blob, {
        width: out.width,
        height: out.height,
        mode: filterMode,
      });
      state.pages.push({
        ...saved,
        thumbUrl: URL.createObjectURL(out.blob),
      });
    }
    updateSaveUi();
    showToast(
      outputs.length === 2
        ? `양면 2쪽 추가됨 (총 ${state.pages.length}쪽)`
        : `${state.pages.length}쪽 스캔됨 · [저장]을 눌러 iCloud에 보관`
    );
  }

  function getContainBox(containerW, containerH, contentW, contentH) {
    if (!contentW || !contentH) {
      return { scale: 1, offX: 0, offY: 0, drawW: containerW, drawH: containerH };
    }
    const scale = Math.min(containerW / contentW, containerH / contentH);
    const drawW = contentW * scale;
    const drawH = contentH * scale;
    const offX = (containerW - drawW) / 2;
    const offY = (containerH - drawH) / 2;
    return { scale, offX, offY, drawW, drawH };
  }

  function drawOverlay(corners, isStable, stableRatio) {
    const rect = overlay.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (overlay.width !== targetW || overlay.height !== targetH) {
      overlay.width = targetW;
      overlay.height = targetH;
    }

    overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    overlayCtx.clearRect(0, 0, rect.width, rect.height);

    if (state.splitBook) {
      overlayCtx.save();
      overlayCtx.setLineDash([8, 6]);
      overlayCtx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      overlayCtx.lineWidth = 2;
      overlayCtx.beginPath();
      overlayCtx.moveTo(rect.width / 2, 16);
      overlayCtx.lineTo(rect.width / 2, rect.height - 16);
      overlayCtx.stroke();
      overlayCtx.restore();
    }

    if (!corners || corners.length !== 4 || !video.videoWidth) return;

    const box = getContainBox(rect.width, rect.height, video.videoWidth, video.videoHeight);
    const pts = corners.map((p) => ({
      x: box.offX + p.x * box.scale,
      y: box.offY + p.y * box.scale,
    }));

    overlayCtx.beginPath();
    overlayCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i += 1) overlayCtx.lineTo(pts[i].x, pts[i].y);
    overlayCtx.closePath();

    overlayCtx.fillStyle = isStable ? 'rgba(34, 197, 94, 0.24)' : 'rgba(34, 197, 94, 0.12)';
    overlayCtx.fill();

    overlayCtx.lineWidth = isStable ? 3.5 : 2.5;
    overlayCtx.strokeStyle = isStable ? '#22c55e' : '#86efac';
    overlayCtx.stroke();

    for (const p of pts) {
      overlayCtx.beginPath();
      overlayCtx.arc(p.x, p.y, 6, 0, Math.PI * 2);
      overlayCtx.fillStyle = '#22c55e';
      overlayCtx.fill();
      overlayCtx.lineWidth = 2;
      overlayCtx.strokeStyle = '#fff';
      overlayCtx.stroke();
    }

    if (state.autoCapture && stableRatio > 0.15) {
      const cx = (pts[0].x + pts[2].x) / 2;
      const cy = (pts[0].y + pts[2].y) / 2;
      overlayCtx.beginPath();
      overlayCtx.arc(cx, cy, 22, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, stableRatio));
      overlayCtx.lineWidth = 4;
      overlayCtx.strokeStyle = '#22c55e';
      overlayCtx.stroke();
    }
  }

  let detectTimer = null;
  function startDetectionLoop() {
    if (detectTimer) clearInterval(detectTimer);
    detectTimer = setInterval(() => {
      if (!state.cameraReady || !state.cvReady || editorModal.classList.contains('show')) return;
      if (video.readyState < 2 || !video.videoWidth) return;

      const maxDim = 480;
      const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      if (workCanvas.width !== w || workCanvas.height !== h) {
        workCanvas.width = w;
        workCanvas.height = h;
      }
      workCtx.drawImage(video, 0, 0, w, h);

      let srcMat = null;
      try {
        srcMat = cv.imread(workCanvas);
        const res = window.DocScanEngine.detectCornersFromMat(cv, srcMat, {
          detectMaxDim: maxDim,
          jscanifyClass: window.jscanify,
        });
        const fullCorners = res.corners
          ? res.corners.map((p) => ({ x: p.x / scale, y: p.y / scale }))
          : null;
        const tracked = state.tracker.update(fullCorners, video.videoWidth, video.videoHeight);
        const stableRatio = tracked.stableCount / state.tracker.stableFramesRequired;

        drawOverlay(tracked.corners, tracked.isStable, stableRatio);

        if (tracked.corners) {
          shutterBtn.classList.add('ready');
          const sharpScore = window.DocScanEngine.computeSharpnessScore(cv, srcMat, res.corners);
          state.lastSharpness = sharpScore;
          const isSharpEnough = sharpScore >= 18;
          hintBanner.textContent = state.autoCapture
            ? tracked.isStable
              ? isSharpEnough
                ? '초점 확인 · 자동 무음 촬영!'
                : '초점 맞추는 중... 잠시 고정해 주세요'
              : '문서 인식됨 · 잠시 멈추면 자동 촬영'
            : '문서 인식됨 · 버튼을 눌러 무음 촬영';

          if (state.autoCapture && tracked.isStable && isSharpEnough && !state.capturing) {
            const now = Date.now();
            if (now - state.lastAutoCaptureAt > 2400) {
              state.lastAutoCaptureAt = now;
              captureFromVideo();
            }
          }
        } else {
          shutterBtn.classList.remove('ready');
          hintBanner.textContent = state.splitBook
            ? '책 양면 중앙을 노란 선에 맞춰 비춰 주세요'
            : '문서 네 모서리가 보이게 비춰 주세요';
        }
      } catch (_) {
      } finally {
        if (srcMat) srcMat.delete();
      }
    }, 100);
  }

  /**
   * 짧은 순간(약 165ms)에 여러 프레임을 모아 라플라시안 분산이 가장 높은(초점이 가장 선명한) 1장을 고른다.
   */
  async function captureSharpestFrame(corners, sampleCount, intervalMs) {
    const count = sampleCount || 4;
    const gap = intervalMs || 55;
    let bestCanvas = null;
    let bestScore = -1;

    for (let i = 0; i < count; i += 1) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, gap));
      }
      if (!video.videoWidth || !video.videoHeight) continue;
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0);

      let score = 0;
      if (state.cvReady && typeof cv !== 'undefined') {
        const m = cv.imread(c);
        try {
          score = window.DocScanEngine.computeSharpnessScore(cv, m, corners);
        } finally {
          m.delete();
        }
      }
      if (!bestCanvas || score > bestScore) {
        bestCanvas = c;
        bestScore = score;
      }
    }
    return { canvas: bestCanvas, score: bestScore };
  }

  async function captureFromVideo() {
    if (!state.cameraReady || !video.videoWidth || state.capturing) return;
    state.capturing = true;
    try {
      let corners = state.tracker.current
        ? state.tracker.current.map((p) => ({ x: p.x, y: p.y }))
        : null;

      // 4프레임 버스트 중 가장 선명한 1장 선택 (미세 손떨림·초점 헌팅 방지)
      const picked = await captureSharpestFrame(corners, 4, 55);
      const fullCanvas = picked.canvas;
      if (!fullCanvas) return;

      triggerSilentFeedback();

      if (!corners && state.cvReady) {
        const m = cv.imread(fullCanvas);
        try {
          corners = window.DocScanEngine.detectCornersFromMat(cv, m, {
            detectMaxDim: 640,
            jscanifyClass: window.jscanify,
          }).corners;
        } finally {
          m.delete();
        }
      }

      if (state.continuous) {
        await addScannedCanvas(fullCanvas, corners, state.filterMode);
      } else {
        openManualEditor(fullCanvas, corners);
      }
    } catch (err) {
      showToast(`촬영 오류: ${err.message}`);
    } finally {
      state.capturing = false;
    }
  }

  // ===== iOS 공유 시트 (Web Share API) -> 파일에 저장 -> iCloud Drive =====
  function downloadFilesFallback(files) {
    for (const f of files) {
      const url = URL.createObjectURL(f);
      const a = document.createElement('a');
      a.href = url;
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
  }

  async function shareFilesToIcloud(files) {
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files }))) {
      try {
        await navigator.share({
          title: 'docscan 스캔 저장',
          files,
        });
        state.pendingShareFiles = null;
        readyShareBar.style.display = 'none';
        showToast('공유 완료! [비우기]로 다음 문서를 준비할 수 있습니다.');
        return { shared: true, method: 'web-share' };
      } catch (err) {
        if (err && err.name === 'AbortError') {
          showToast('저장을 취소했습니다. 스캔 페이지는 그대로 남아 있습니다.');
          return { shared: false, method: 'cancelled' };
        }
        if (err && err.name === 'NotAllowedError') {
          // OCR 등 긴 작업 뒤 사용자 제스처 만료 -> 1탭 버튼으로 즉시 재호출 가능하게 표시
          state.pendingShareFiles = files;
          readyShareText.textContent = `${files[0].name} 준비 완료 — 아래 버튼을 눌러 iCloud에 저장하세요`;
          readyShareBar.style.display = 'flex';
          return { shared: false, method: 'needs-gesture' };
        }
        throw err;
      }
    }

    // 데스크톱 등 Web Share 미지원 브라우저 폴백: 직접 다운로드
    downloadFilesFallback(files);
    showToast(`${files.length}개 파일을 기기에 저장했습니다.`);
    return { shared: true, method: 'download' };
  }

  async function handleSaveClick() {
    if (state.pages.length === 0 || state.saving) return;
    state.saving = true;
    saveBtn.disabled = true;
    readyShareBar.style.display = 'none';

    const stamp = formatDateStamp();
    const timeTag = formatTimeStamp();

    try {
      let filesToShare = [];

      if (state.exportFormat === 'jpg') {
        filesToShare = state.pages.map((p, idx) => {
          const num = String(idx + 1).padStart(3, '0');
          return new File([p.blob], `스캔_${stamp}_${timeTag}_${num}.jpg`, { type: 'image/jpeg' });
        });
        if (filesToShare.length > 20) {
          showToast('JPG가 20장을 넘습니다. 많은 페이지는 PDF 형식을 권장합니다.');
        }
      } else {
        const blobs = state.pages.map((p) => p.blob);
        let pdfBlob;
        if (state.ocrEnabled) {
          saveBtn.textContent = 'OCR 중...';
          pdfBlob = await window.DocScanBrowserOcr.buildSearchablePdfBlob(blobs, (msg) => {
            hintBanner.textContent = msg;
          });
        } else {
          saveBtn.textContent = 'PDF 중...';
          pdfBlob = await window.DocScanPdfBuilder.buildPdfBlobFromJpegBlobs(blobs);
        }
        const pdfName = `스캔_${stamp}_${timeTag}.pdf`;
        filesToShare = [new File([pdfBlob], pdfName, { type: 'application/pdf' })];
      }

      await shareFilesToIcloud(filesToShare);
    } catch (err) {
      showToast(`저장 오류: ${err.message}`);
    } finally {
      state.saving = false;
      updateSaveUi();
    }
  }

  // ===== 수동 꼭짓점 편집 모달 =====
  function openManualEditor(sourceCanvas, detectedCorners) {
    state.editSourceCanvas = sourceCanvas;
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    const padX = Math.round(w * 0.08);
    const padY = Math.round(h * 0.08);
    state.editCorners =
      detectedCorners && detectedCorners.length === 4
        ? detectedCorners.map((p) => ({ x: p.x, y: p.y }))
        : [
            { x: padX, y: padY },
            { x: w - padX, y: padY },
            { x: w - padX, y: h - padY },
            { x: padX, y: h - padY },
          ];
    syncEditorFilterButtons();
    editorModal.classList.add('show');
    requestAnimationFrame(renderEditor);
  }

  function syncEditorFilterButtons() {
    document.querySelectorAll('[data-editor-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.editorFilter === state.filterMode);
    });
  }

  function renderEditor() {
    if (!state.editSourceCanvas) return;
    const rect = editorCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    editorCanvas.width = Math.round(rect.width * dpr);
    editorCanvas.height = Math.round(rect.height * dpr);
    editorCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    editorCtx.clearRect(0, 0, rect.width, rect.height);

    const src = state.editSourceCanvas;
    const box = getContainBox(rect.width, rect.height, src.width, src.height);
    state.editTransform = box;
    editorCtx.drawImage(src, box.offX, box.offY, box.drawW, box.drawH);

    const pts = state.editCorners.map((p) => ({
      x: box.offX + p.x * box.scale,
      y: box.offY + p.y * box.scale,
    }));

    editorCtx.beginPath();
    editorCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < 4; i += 1) editorCtx.lineTo(pts[i].x, pts[i].y);
    editorCtx.closePath();
    editorCtx.fillStyle = 'rgba(34, 197, 94, 0.16)';
    editorCtx.fill();
    editorCtx.lineWidth = 2.5;
    editorCtx.strokeStyle = '#22c55e';
    editorCtx.stroke();

    pts.forEach((p) => {
      editorCtx.beginPath();
      editorCtx.arc(p.x, p.y, 16, 0, Math.PI * 2);
      editorCtx.fillStyle = 'rgba(34, 197, 94, 0.85)';
      editorCtx.fill();
      editorCtx.lineWidth = 3;
      editorCtx.strokeStyle = '#fff';
      editorCtx.stroke();
    });
  }

  function pointerToImageCoords(e) {
    const rect = editorCanvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const { scale, offX, offY } = state.editTransform;
    const src = state.editSourceCanvas;
    return {
      px,
      py,
      ix: Math.max(0, Math.min(src.width - 1, (px - offX) / scale)),
      iy: Math.max(0, Math.min(src.height - 1, (py - offY) / scale)),
    };
  }

  editorCanvas.addEventListener('pointerdown', (e) => {
    if (!state.editCorners) return;
    const { px, py } = pointerToImageCoords(e);
    const { scale, offX, offY } = state.editTransform;
    let bestIdx = -1;
    let bestDist = 44;
    state.editCorners.forEach((c, i) => {
      const cx = offX + c.x * scale;
      const cy = offY + c.y * scale;
      const d = Math.hypot(px - cx, py - cy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    });
    if (bestIdx >= 0) {
      state.editDragIndex = bestIdx;
      editorCanvas.setPointerCapture(e.pointerId);
    }
  });

  editorCanvas.addEventListener('pointermove', (e) => {
    if (state.editDragIndex < 0) return;
    const { ix, iy } = pointerToImageCoords(e);
    state.editCorners[state.editDragIndex] = { x: ix, y: iy };
    renderEditor();
  });

  editorCanvas.addEventListener('pointerup', () => {
    state.editDragIndex = -1;
  });

  editorCancelBtn.addEventListener('click', () => {
    editorModal.classList.remove('show');
    state.editSourceCanvas = null;
  });

  editorConfirmBtn.addEventListener('click', async () => {
    if (!state.editSourceCanvas) return;
    editorConfirmBtn.disabled = true;
    editorConfirmBtn.textContent = '보정 중...';
    try {
      const src = state.editSourceCanvas;
      const corners = state.editCorners;
      editorModal.classList.remove('show');
      state.editSourceCanvas = null;
      await addScannedCanvas(src, corners, state.filterMode);
    } catch (err) {
      showToast(`보정 오류: ${err.message}`);
    } finally {
      editorConfirmBtn.disabled = false;
      editorConfirmBtn.textContent = '페이지 추가';
    }
  });

  // ===== 카메라 초기화 (iOS Safari + 홈 화면 PWA 대응) =====
  let activeStream = null;

  function stopCamera() {
    if (detectTimer) {
      clearInterval(detectTimer);
      detectTimer = null;
    }
    if (activeStream) {
      activeStream.getTracks().forEach((t) => {
        try { t.stop(); } catch (_) {}
      });
      activeStream = null;
    }
    video.srcObject = null;
    state.cameraReady = false;
  }

  function updateResPill() {
    if (!resPill) return;
    if (video.videoWidth && video.videoHeight) {
      resPill.textContent = `${video.videoWidth}×${video.videoHeight}`;
    } else {
      resPill.textContent = '온디바이스';
    }
  }

  async function attachStream(stream) {
    stopCamera();
    cameraFallback.classList.remove('show');
    activeStream = stream;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.srcObject = stream;
    await video.play();
    state.cameraReady = true;
    updateResPill();
    // 지원 기기에서 연속 자동 초점 요청
    try {
      const track = stream.getVideoTracks && stream.getVideoTracks()[0];
      if (track && track.getCapabilities && track.applyConstraints) {
        const caps = track.getCapabilities();
        if (caps.focusMode && caps.focusMode.includes('continuous')) {
          await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
        }
      }
    } catch (_) {}
    hintBanner.textContent = state.cvReady
      ? '문서를 비추면 자동으로 무음 촬영합니다'
      : '문서 인식 엔진을 불러오는 중...';
    startDetectionLoop();
  }

  async function startCamera() {
    cameraFallback.classList.remove('show');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fallbackReason.textContent =
        'HTTPS 주소에서 Safari로 열어야 무음 카메라를 사용할 수 있습니다. 아래 [사진 불러오기]도 쓸 수 있습니다.';
      cameraFallback.classList.add('show');
      return;
    }
    // iPhone 후면 카메라가 낼 수 있는 최대 영상 해상도부터 순차 요청 (4032x3024 -> 4K 3840x2160 -> FHD 1920x1080)
    const profiles = [
      { facingMode: { ideal: 'environment' }, width: { ideal: 4032 }, height: { ideal: 3024 } },
      { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
      { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      { facingMode: { ideal: 'environment' } },
    ];
    let lastErr = null;
    for (const videoConstraint of profiles) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: videoConstraint,
        });
        await attachStream(stream);
        return;
      } catch (err) {
        lastErr = err;
        if (err && (err.name === 'NotAllowedError' || err.name === 'NotFoundError')) {
          break; // 권한 거부·카메라 없음은 재시도 불필요
        }
      }
    }
    const isStandalone = Boolean(window.navigator.standalone);
    const msg = lastErr ? lastErr.message : '알 수 없는 오류';
    fallbackReason.textContent = isStandalone
      ? `홈 화면 앱에서 카메라를 열지 못했습니다(${msg}). Safari 탭에서 열어 보거나 [카메라 다시 열기]를 눌러 주세요.`
      : `카메라 권한 오류(${msg}). Safari 카메라 권한을 허용하거나 [사진 불러오기]를 사용해 주세요.`;
    cameraFallback.classList.add('show');
  }

  video.addEventListener('loadedmetadata', updateResPill);
  video.addEventListener('resize', updateResPill);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopCamera();
    } else if (!editorModal.classList.contains('show')) {
      startCamera();
    }
  });

  function waitForOpenCV() {
    let hookInstalled = false;
    function markReady() {
      if (state.cvReady) return;
      state.cvReady = true;
      cvStatus.textContent = '준비됨';
      cvStatus.classList.add('ok');
      if (state.cameraReady) {
        hintBanner.textContent = state.autoCapture
          ? '문서를 비추면 자동으로 무음 촬영합니다'
          : '문서 네 모서리가 보이게 비춰 주세요';
      }
    }

    const check = () => {
      if (state.cvReady) return;
      if (typeof cv !== 'undefined') {
        if (cv.Mat) {
          markReady();
          return;
        }
        if (!hookInstalled) {
          hookInstalled = true;
          const prev = cv.onRuntimeInitialized;
          cv.onRuntimeInitialized = () => {
            if (typeof prev === 'function') prev();
            markReady();
          };
        }
      }
      setTimeout(check, 150);
    };
    check();
  }

  // ===== UI 이벤트 =====
  document.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterMode = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      syncEditorFilterButtons();
    });
  });

  document.querySelectorAll('[data-editor-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filterMode = btn.dataset.editorFilter;
      document.querySelectorAll('[data-filter]').forEach((b) =>
        b.classList.toggle('active', b.dataset.filter === state.filterMode)
      );
      syncEditorFilterButtons();
    });
  });

  document.querySelectorAll('[data-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.exportFormat = btn.dataset.format;
      document.querySelectorAll('[data-format]').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
      ocrBtn.disabled = state.exportFormat !== 'pdf';
      if (state.exportFormat !== 'pdf' && state.ocrEnabled) {
        state.ocrEnabled = false;
        ocrBtn.classList.remove('active');
        ocrBtn.textContent = 'OCR OFF';
      }
    });
  });

  continuousBtn.addEventListener('click', () => {
    state.continuous = !state.continuous;
    continuousBtn.classList.toggle('active', state.continuous);
    continuousBtn.textContent = state.continuous ? '연속 ON' : '확인 후 추가';
  });

  autoBtn.addEventListener('click', () => {
    state.autoCapture = !state.autoCapture;
    autoBtn.classList.toggle('active', state.autoCapture);
    autoBtn.textContent = state.autoCapture ? '자동 ON' : '자동 OFF';
    state.tracker.reset();
  });

  if (hqBtn) {
    hqBtn.addEventListener('click', () => {
      state.highQuality = !state.highQuality;
      hqBtn.classList.toggle('active', state.highQuality);
      hqBtn.textContent = state.highQuality ? '고화질' : '표준';
      showToast(state.highQuality ? '고화질 모드 (최대 3600px · JPEG 94%)' : '표준 모드 (최대 2000px · 용량 절약)');
    });
  }

  ocrBtn.addEventListener('click', () => {
    if (state.exportFormat !== 'pdf') return;
    state.ocrEnabled = !state.ocrEnabled;
    ocrBtn.classList.toggle('active', state.ocrEnabled);
    ocrBtn.textContent = state.ocrEnabled ? 'OCR ON' : 'OCR OFF';
  });

  splitBookBtn.addEventListener('click', () => {
    state.splitBook = !state.splitBook;
    splitBookBtn.classList.toggle('active', state.splitBook);
    splitBookBtn.textContent = state.splitBook ? '양면 ON' : '양면 OFF';
  });

  clearBtn.addEventListener('click', async () => {
    await window.DocScanStore.clearPages();
    for (const p of state.pages) URL.revokeObjectURL(p.thumbUrl);
    state.pages = [];
    state.pendingShareFiles = null;
    readyShareBar.style.display = 'none';
    updateSaveUi();
    showToast('촬영 목록을 비웠습니다.');
  });

  shutterBtn.addEventListener('click', captureFromVideo);
  saveBtn.addEventListener('click', handleSaveClick);
  retryCameraBtn.addEventListener('click', startCamera);
  readyShareBtn.addEventListener('click', async () => {
    if (!state.pendingShareFiles) return;
    await shareFilesToIcloud(state.pendingShareFiles);
  });
  readyShareCloseBtn.addEventListener('click', () => {
    readyShareBar.style.display = 'none';
  });

  importBtn.addEventListener('click', () => fileInput.click());
  fallbackFileBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    for (const file of files) {
      await new Promise((resolve) => {
        const img = new Image();
        img.onload = async () => {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0);
          URL.revokeObjectURL(img.src);

          let corners = null;
          if (state.cvReady) {
            const m = cv.imread(c);
            try {
              corners = window.DocScanEngine.detectCornersFromMat(cv, m, {
                detectMaxDim: 640,
                jscanifyClass: window.jscanify,
              }).corners;
            } finally {
              m.delete();
            }
          }
          if (state.continuous || files.length > 1) {
            await addScannedCanvas(c, corners, state.filterMode);
          } else {
            openManualEditor(c, corners);
          }
          resolve();
        };
        img.onerror = () => resolve();
        img.src = URL.createObjectURL(file);
      });
    }
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // 테스트용 훅 (가짜 비디오 스트림 주입 검증용)
  window.__docscanTest = {
    attachStream,
    captureFromVideo,
    captureSharpestFrame,
    getState: () => ({
      cvReady: state.cvReady,
      cameraReady: state.cameraReady,
      pagesCount: state.pages.length,
      exportFormat: state.exportFormat,
      filterMode: state.filterMode,
      highQuality: state.highQuality,
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      lastSharpness: state.lastSharpness,
    }),
  };

  restoreStoredPages();
  waitForOpenCV();
  startCamera();
})();
