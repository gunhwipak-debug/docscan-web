/*!
 * DocScanEngine - OpenCV.js + jscanify 기반 문서 테두리 탐지·원근 보정·화질 보정 엔진
 * 브라우저(window.DocScanEngine)와 Node.js(module.exports) 공용
 */
(function (global, factory) {
  if (typeof exports === 'object' && typeof module !== 'undefined') {
    module.exports = factory();
  } else {
    global.DocScanEngine = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function dist(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /**
   * 4개 꼭짓점을 [topLeft, topRight, bottomRight, bottomLeft] 순서로 정렬한다.
   */
  function orderCorners(pts) {
    if (!pts || pts.length !== 4) return null;
    const sortedBySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const topLeft = sortedBySum[0];
    const bottomRight = sortedBySum[3];
    const rest = [sortedBySum[1], sortedBySum[2]].sort((a, b) => (a.y - a.x) - (b.y - b.x));
    const topRight = rest[0];
    const bottomLeft = rest[1];
    return [topLeft, topRight, bottomRight, bottomLeft];
  }

  /**
   * 사각형 넓이 (신발끈 공식)
   */
  function quadArea(q) {
    let sum = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
  }

  /**
   * 4개 모서리 내각이 문서로 타당한 범위(35~145도)인지 검사한다.
   */
  function isValidQuad(q, imgW, imgH) {
    if (!q || q.length !== 4) return false;
    const area = quadArea(q);
    const frameArea = imgW * imgH;
    if (area < frameArea * 0.08 || area > frameArea * 0.98) return false;

    for (let i = 0; i < 4; i += 1) {
      const prev = q[(i + 3) % 4];
      const curr = q[i];
      const next = q[(i + 1) % 4];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      if (len1 < 20 || len2 < 20) return false;
      const cos = (v1x * v2x + v1y * v2y) / (len1 * len2);
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      if (angle < 35 || angle > 145) return false;
    }
    return true;
  }

  function extractBestQuadFromBinary(cv, binaryMat, imgW, imgH) {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    let bestQuad = null;
    let bestArea = 0;

    try {
      cv.findContours(binaryMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      const items = [];
      for (let i = 0; i < contours.size(); i += 1) {
        const c = contours.get(i);
        const area = cv.contourArea(c);
        c.delete();
        if (area >= imgW * imgH * 0.08) {
          items.push({ idx: i, area });
        }
      }
      items.sort((a, b) => b.area - a.area);

      const maxCheck = Math.min(items.length, 6);
      for (let k = 0; k < maxCheck; k += 1) {
        const contour = contours.get(items[k].idx);
        const peri = cv.arcLength(contour, true);
        let foundForContour = false;

        for (const epsFactor of [0.02, 0.03, 0.04, 0.015]) {
          const approx = new cv.Mat();
          try {
            cv.approxPolyDP(contour, approx, epsFactor * peri, true);
            if (approx.rows === 4 && cv.isContourConvex(approx)) {
              const pts = [];
              for (let r = 0; r < 4; r += 1) {
                pts.push({
                  x: approx.data32S[r * 2],
                  y: approx.data32S[r * 2 + 1],
                });
              }
              const ordered = orderCorners(pts);
              if (isValidQuad(ordered, imgW, imgH)) {
                const area = quadArea(ordered);
                if (area > bestArea) {
                  bestArea = area;
                  bestQuad = ordered;
                }
                foundForContour = true;
              }
            }
          } finally {
            approx.delete();
          }
          if (foundForContour) break;
        }
        contour.delete();
        if (bestQuad) break;
      }
    } finally {
      contours.delete();
      hierarchy.delete();
    }
    return bestQuad;
  }

  /**
   * OpenCV cv.Mat에서 문서 4꼭짓점을 탐지한다.
   * 반환값: { corners: [TL, TR, BR, BL], method: 'otsu'|'canny'|'jscanify', elapsedMs } 또는 null
   */
  function detectCornersFromMat(cv, srcMat, options) {
    const opts = options || {};
    const maxDim = opts.detectMaxDim || 480;
    const jscanifyClass = opts.jscanifyClass || (typeof jscanify !== 'undefined' ? jscanify : null);
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const smallW = Math.max(1, Math.round(origW * scale));
    const smallH = Math.max(1, Math.round(origH * scale));

    const small = new cv.Mat();
    const gray = new cv.Mat();
    const closed = new cv.Mat();
    const blurred = new cv.Mat();
    const kernelClose = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7));
    const kernelDilate = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));

    let quad = null;
    let method = null;

    try {
      if (scale < 1) {
        cv.resize(srcMat, small, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
      } else {
        srcMat.copyTo(small);
      }

      if (small.channels() === 4) {
        cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      } else if (small.channels() === 3) {
        cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      } else {
        small.copyTo(gray);
      }

      // 1) 내부 텍스트를 덮어 문서를 하나의 영역으로 만드는 모폴로지 닫힘
      cv.morphologyEx(gray, closed, cv.MORPH_CLOSE, kernelClose, new cv.Point(-1, -1), 2);
      cv.GaussianBlur(closed, blurred, new cv.Size(5, 5), 0);

      // 2) 전략 A: Otsu 이진화 (어두운/나무 책상 위 밝은 종이에 매우 강함)
      const otsu = new cv.Mat();
      try {
        cv.threshold(blurred, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
        quad = extractBestQuadFromBinary(cv, otsu, smallW, smallH);
        if (quad) method = 'otsu';
      } finally {
        otsu.delete();
      }

      // 3) 전략 B: Canny 엣지 + 팽창 (밝은 책상이나 유색 종이 대응)
      if (!quad) {
        const edges = new cv.Mat();
        const dilated = new cv.Mat();
        try {
          cv.Canny(blurred, edges, 45, 140);
          cv.dilate(edges, dilated, kernelDilate, new cv.Point(-1, -1), 2);
          quad = extractBestQuadFromBinary(cv, dilated, smallW, smallH);
          if (quad) method = 'canny';
        } finally {
          edges.delete();
          dilated.delete();
        }
      }

      // 4) 전략 C: jscanify 폴백
      if (!quad && jscanifyClass) {
        const scanner = new jscanifyClass();
        const contour = scanner.findPaperContour(small);
        if (contour) {
          try {
            const cp = scanner.getCornerPoints(contour);
            if (cp.topLeftCorner && cp.topRightCorner && cp.bottomRightCorner && cp.bottomLeftCorner) {
              const ordered = orderCorners([
                cp.topLeftCorner,
                cp.topRightCorner,
                cp.bottomRightCorner,
                cp.bottomLeftCorner,
              ]);
              if (isValidQuad(ordered, smallW, smallH)) {
                quad = ordered;
                method = 'jscanify';
              }
            }
          } finally {
            contour.delete();
          }
        }
      }

      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (!quad) return { corners: null, method: null, elapsedMs };

      const inv = 1 / scale;
      const fullCorners = quad.map((p) => ({
        x: Math.max(0, Math.min(origW - 1, p.x * inv)),
        y: Math.max(0, Math.min(origH - 1, p.y * inv)),
      }));
      return { corners: fullCorners, method, elapsedMs };
    } finally {
      small.delete();
      gray.delete();
      closed.delete();
      blurred.delete();
      kernelClose.delete();
      kernelDilate.delete();
    }
  }

  /**
   * 4꼭짓점으로 원근 보정(호모그래피)을 수행하고 새 cv.Mat(RGBA)을 반환한다.
   * 호출자가 반환된 Mat을 .delete() 해야 한다.
   */
  function warpFromMat(cv, srcMat, corners, options) {
    const opts = options || {};
    const maxOutputDim = opts.maxOutputDim || 3600;
    const ordered = orderCorners(corners);
    if (!ordered) {
      throw new Error('유효한 4개 꼭짓점이 필요합니다.');
    }

    const [tl, tr, br, bl] = ordered;
    const widthTop = dist(tl, tr);
    const widthBottom = dist(bl, br);
    const heightLeft = dist(tl, bl);
    const heightRight = dist(tr, br);

    let outW = Math.max(100, Math.round(Math.max(widthTop, widthBottom)));
    let outH = Math.max(100, Math.round(Math.max(heightLeft, heightRight)));

    const maxSide = Math.max(outW, outH);
    if (maxSide > maxOutputDim) {
      const ratio = maxOutputDim / maxSide;
      outW = Math.round(outW * ratio);
      outH = Math.round(outH * ratio);
    }

    const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      tl.x, tl.y,
      tr.x, tr.y,
      br.x, br.y,
      bl.x, bl.y,
    ]);
    const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      0, 0,
      outW - 1, 0,
      outW - 1, outH - 1,
      0, outH - 1,
    ]);
    const M = cv.getPerspectiveTransform(srcTri, dstTri);
    const dst = new cv.Mat();

    try {
      // INTER_CUBIC: 작은 글자 획 번짐을 최소화하는 고화질 보간
      cv.warpPerspective(
        srcMat,
        dst,
        M,
        new cv.Size(outW, outH),
        cv.INTER_CUBIC,
        cv.BORDER_REPLICATE,
        new cv.Scalar()
      );
      return dst;
    } finally {
      srcTri.delete();
      dstTri.delete();
      M.delete();
    }
  }

  /**
   * 프레임 선명도 점수 (라플라시안 분산, 높을수록 초점이 잘 맞고 흔들림이 적음).
   * corners가 주어지면 문서 내부 영역 위주로 계산한다.
   */
  function computeSharpnessScore(cv, srcMat, corners) {
    const origW = srcMat.cols;
    const origH = srcMat.rows;
    let rx = Math.round(origW * 0.15);
    let ry = Math.round(origH * 0.15);
    let rw = Math.round(origW * 0.70);
    let rh = Math.round(origH * 0.70);

    if (corners && corners.length === 4) {
      const xs = corners.map((p) => p.x);
      const ys = corners.map((p) => p.y);
      const minX = Math.max(0, Math.floor(Math.min(...xs)));
      const maxX = Math.min(origW - 1, Math.ceil(Math.max(...xs)));
      const minY = Math.max(0, Math.floor(Math.min(...ys)));
      const maxY = Math.min(origH - 1, Math.ceil(Math.max(...ys)));
      const bw = maxX - minX;
      const bh = maxY - minY;
      if (bw >= 60 && bh >= 60) {
        // 테두리 여백 10% 안쪽만 측정해 배경 책상 질감의 영향을 줄임
        rx = minX + Math.round(bw * 0.1);
        ry = minY + Math.round(bh * 0.1);
        rw = Math.max(32, Math.round(bw * 0.8));
        rh = Math.max(32, Math.round(bh * 0.8));
      }
    }

    const roi = srcMat.roi(new cv.Rect(rx, ry, Math.min(rw, origW - rx), Math.min(rh, origH - ry)));
    const small = new cv.Mat();
    const gray = new cv.Mat();
    const lap = new cv.Mat();
    const mean = new cv.Mat();
    const stddev = new cv.Mat();

    try {
      // 고정 기준 폭(640px)으로 리사이즈해 해상도에 무관하게 일관된 선명도 비교
      const targetMax = 640;
      const sc = Math.min(1, targetMax / Math.max(roi.cols, roi.rows));
      if (sc < 1) {
        cv.resize(
          roi,
          small,
          new cv.Size(Math.max(16, Math.round(roi.cols * sc)), Math.max(16, Math.round(roi.rows * sc))),
          0,
          0,
          cv.INTER_AREA
        );
      } else {
        roi.copyTo(small);
      }

      if (small.channels() === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      else if (small.channels() === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      else small.copyTo(gray);

      cv.Laplacian(gray, lap, cv.CV_64F);
      cv.meanStdDev(lap, mean, stddev);
      const sd = stddev.data64F[0];
      return sd * sd;
    } finally {
      roi.delete();
      small.delete();
      gray.delete();
      lap.delete();
      mean.delete();
      stddev.delete();
    }
  }

  /**
   * 약한 언샤프 마스크(Unsharp Mask): 작은 글자 획을 또렷하게 하되 테두리 거칠어짐(halo)을 억제한다.
   */
  function applyUnsharpMask(cv, rgbMat, amount, sigma) {
    const a = amount ?? 0.45;
    const s = sigma ?? 1.05;
    const blurred = new cv.Mat();
    const sharpened = new cv.Mat();
    try {
      cv.GaussianBlur(rgbMat, blurred, new cv.Size(0, 0), s, s, cv.BORDER_REPLICATE);
      cv.addWeighted(rgbMat, 1.0 + a, blurred, -a, 0, sharpened);
      return sharpened;
    } finally {
      blurred.delete();
    }
  }

  /**
   * 조명 균일화 + 대비 보정 + 약한 선명화 (original | document | color | bw)
   * 입력 Mat을 보정한 새 RGBA Mat을 반환한다. 호출자가 반환된 Mat을 .delete() 해야 한다.
   */
  function enhanceMat(cv, srcMat, mode) {
    const m = mode || 'document';
    const out = new cv.Mat();

    // 'original' 모드: 필터·명암 보정 없이 원근 자르기 결과 그대로 반환 (사진 느낌 그대로)
    if (m === 'original') {
      if (srcMat.channels() === 4) {
        srcMat.copyTo(out);
      } else if (srcMat.channels() === 3) {
        cv.cvtColor(srcMat, out, cv.COLOR_RGB2RGBA);
      } else {
        cv.cvtColor(srcMat, out, cv.COLOR_GRAY2RGBA);
      }
      return out;
    }

    if (m === 'color') {
      // 자연스러운 색감 유지 + 가벼운 대비 + 약한 언샤프 마스크
      const rgb = new cv.Mat();
      let sharp = null;
      try {
        if (srcMat.channels() === 4) {
          cv.cvtColor(srcMat, rgb, cv.COLOR_RGBA2RGB);
        } else {
          srcMat.copyTo(rgb);
        }
        rgb.convertTo(rgb, -1, 1.05, 2);
        sharp = applyUnsharpMask(cv, rgb, 0.35, 1.0);
        cv.cvtColor(sharp, out, cv.COLOR_RGB2RGBA);
        return out;
      } finally {
        rgb.delete();
        if (sharp) sharp.delete();
      }
    }

    // document / bw 공통: 배경 조명 추정으로 그림자 완화
    const rgb = new cv.Mat();
    const gray = new cv.Mat();
    const bgSmall = new cv.Mat();
    const bgFull = new cv.Mat();
    const norm = new cv.Mat();

    try {
      if (srcMat.channels() === 4) {
        cv.cvtColor(srcMat, rgb, cv.COLOR_RGBA2RGB);
      } else if (srcMat.channels() === 3) {
        srcMat.copyTo(rgb);
      } else {
        cv.cvtColor(srcMat, rgb, cv.COLOR_GRAY2RGB);
      }

      const bgScale = Math.min(1, 180 / Math.max(rgb.cols, rgb.rows));
      const bwW = Math.max(8, Math.round(rgb.cols * bgScale));
      const bwH = Math.max(8, Math.round(rgb.rows * bgScale));
      const kSize = new cv.Size(21, 21);
      const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, kSize);

      try {
        if (m === 'bw') {
          cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
          cv.resize(gray, bgSmall, new cv.Size(bwW, bwH), 0, 0, cv.INTER_AREA);
          cv.morphologyEx(bgSmall, bgSmall, cv.MORPH_CLOSE, kernel);
          cv.GaussianBlur(bgSmall, bgSmall, new cv.Size(13, 13), 0);
          cv.resize(bgSmall, bgFull, new cv.Size(gray.cols, gray.rows), 0, 0, cv.INTER_LINEAR);

          cv.divide(gray, bgFull, norm, 255, cv.CV_8U);
          const bin = new cv.Mat();
          try {
            cv.adaptiveThreshold(
              norm,
              bin,
              255,
              cv.ADAPTIVE_THRESH_GAUSSIAN_C,
              cv.THRESH_BINARY,
              21,
              11
            );
            cv.cvtColor(bin, out, cv.COLOR_GRAY2RGBA);
          } finally {
            bin.delete();
          }
          return out;
        }

        // 'document' 모드 (개선):
        // 1) 과한 100% 배경 나눗셈 대신 72% 조명 평탄화 + 28% 원본 블렌딩으로 가는 글자·중간톤 손실 방지
        // 2) 부드러운 대비 보정(1.12, -16)으로 배경은 깨끗하게, 작은 글자는 또렷하게
        // 3) 약한 언샤프 마스크(amount=0.45, sigma=1.05)로 글자 획 선명화
        const channels = new cv.MatVector();
        const enhancedChannels = new cv.MatVector();
        try {
          cv.split(rgb, channels);
          for (let c = 0; c < 3; c += 1) {
            const ch = channels.get(c);
            const chSmall = new cv.Mat();
            const chBg = new cv.Mat();
            const chNorm = new cv.Mat();
            const chBlend = new cv.Mat();
            try {
              cv.resize(ch, chSmall, new cv.Size(bwW, bwH), 0, 0, cv.INTER_AREA);
              cv.morphologyEx(chSmall, chSmall, cv.MORPH_CLOSE, kernel);
              cv.GaussianBlur(chSmall, chSmall, new cv.Size(13, 13), 0);
              cv.resize(chSmall, chBg, new cv.Size(ch.cols, ch.rows), 0, 0, cv.INTER_LINEAR);
              cv.divide(ch, chBg, chNorm, 255, cv.CV_8U);
              cv.addWeighted(chNorm, 0.72, ch, 0.28, 0, chBlend);
              chBlend.convertTo(chBlend, -1, 1.12, -16);
              enhancedChannels.push_back(chBlend);
            } finally {
              ch.delete();
              chSmall.delete();
              chBg.delete();
              chNorm.delete();
              chBlend.delete();
            }
          }
          const merged = new cv.Mat();
          let sharp = null;
          try {
            cv.merge(enhancedChannels, merged);
            sharp = applyUnsharpMask(cv, merged, 0.45, 1.05);
            cv.cvtColor(sharp, out, cv.COLOR_RGB2RGBA);
          } finally {
            merged.delete();
            if (sharp) sharp.delete();
          }
        } finally {
          channels.delete();
          enhancedChannels.delete();
        }
        return out;
      } finally {
        kernel.delete();
      }
    } finally {
      rgb.delete();
      gray.delete();
      bgSmall.delete();
      bgFull.delete();
      norm.delete();
    }
  }

  /**
   * 실시간 카메라 프레임 간 모서리 스무딩 + 안정화 감지
   */
  class CornerTracker {
    constructor(options) {
      const opts = options || {};
      this.alpha = opts.alpha ?? 0.35;
      this.stableThresholdRatio = opts.stableThresholdRatio ?? 0.015;
      this.stableFramesRequired = opts.stableFramesRequired ?? 10;
      this.missLimit = opts.missLimit ?? 5;
      this.current = null;
      this.stableCount = 0;
      this.missCount = 0;
    }

    reset() {
      this.current = null;
      this.stableCount = 0;
      this.missCount = 0;
    }

    update(detectedCorners, frameW, frameH) {
      if (!detectedCorners) {
        this.missCount += 1;
        this.stableCount = 0;
        if (this.missCount >= this.missLimit) {
          this.current = null;
        }
        return {
          corners: this.current,
          detected: false,
          stableCount: 0,
          isStable: false,
        };
      }

      this.missCount = 0;
      if (!this.current) {
        this.current = detectedCorners.map((p) => ({ x: p.x, y: p.y }));
        this.stableCount = 1;
      } else {
        const diag = Math.hypot(frameW, frameH);
        let maxShift = 0;
        for (let i = 0; i < 4; i += 1) {
          const shift = dist(this.current[i], detectedCorners[i]);
          if (shift > maxShift) maxShift = shift;
        }

        // 큰 점프(새 문서)면 즉시 스냅, 작은 움직임이면 EMA 스무딩
        if (maxShift > diag * 0.18) {
          this.current = detectedCorners.map((p) => ({ x: p.x, y: p.y }));
          this.stableCount = 1;
        } else {
          for (let i = 0; i < 4; i += 1) {
            this.current[i] = {
              x: this.current[i].x * (1 - this.alpha) + detectedCorners[i].x * this.alpha,
              y: this.current[i].y * (1 - this.alpha) + detectedCorners[i].y * this.alpha,
            };
          }
          if (maxShift < diag * this.stableThresholdRatio) {
            this.stableCount += 1;
          } else {
            this.stableCount = 0;
          }
        }
      }

      return {
        corners: this.current,
        detected: true,
        stableCount: this.stableCount,
        isStable: this.stableCount >= this.stableFramesRequired,
      };
    }
  }

  return {
    orderCorners,
    quadArea,
    isValidQuad,
    detectCornersFromMat,
    warpFromMat,
    computeSharpnessScore,
    applyUnsharpMask,
    enhanceMat,
    CornerTracker,
  };
});
