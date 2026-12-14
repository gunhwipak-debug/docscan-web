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

  function polyArea(pts) {
    if (!pts || pts.length < 3) return 0;
    let sum = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      sum += a.x * b.y - b.x * a.y;
    }
    return Math.abs(sum) / 2;
  }

  /**
   * 두 볼록 사각형([TL, TR, BR, BL], 화면 좌표계 시계방향)의 교집합/합집합 비율(IoU)을 계산한다.
   */
  function quadIoU(q1, q2) {
    if (!q1 || !q2 || q1.length !== 4 || q2.length !== 4) return 0;
    const a1 = quadArea(q1);
    const a2 = quadArea(q2);
    if (a1 <= 1 || a2 <= 1) return 0;

    let output = q1.map((p) => ({ x: p.x, y: p.y }));
    for (let e = 0; e < 4; e += 1) {
      const cp1 = q2[e];
      const cp2 = q2[(e + 1) % 4];
      const ex = cp2.x - cp1.x;
      const ey = cp2.y - cp1.y;
      const input = output;
      output = [];
      if (input.length === 0) break;

      const inside = (p) => ex * (p.y - cp1.y) - ey * (p.x - cp1.x) >= 0;
      const intersect = (s, end) => {
        const dx = end.x - s.x;
        const dy = end.y - s.y;
        const denom = ex * dy - ey * dx;
        if (Math.abs(denom) < 1e-9) return { x: s.x, y: s.y };
        const t = (ex * (cp1.y - s.y) - ey * (cp1.x - s.x)) / denom;
        return { x: s.x + t * dx, y: s.y + t * dy };
      };

      let s = input[input.length - 1];
      let sIn = inside(s);
      for (let i = 0; i < input.length; i += 1) {
        const end = input[i];
        const eIn = inside(end);
        if (eIn) {
          if (!sIn) output.push(intersect(s, end));
          output.push(end);
        } else if (sIn) {
          output.push(intersect(s, end));
        }
        s = end;
        sIn = eIn;
      }
    }

    const inter = polyArea(output);
    const union = a1 + a2 - inter;
    return union > 0 ? inter / union : 0;
  }

  /**
   * 4개 모서리 내각과 기본 기하 조건이 문서로 타당한지 검사한다.
   */
  function isValidQuad(q, imgW, imgH) {
    if (!q || q.length !== 4) return false;
    const area = quadArea(q);
    const frameArea = imgW * imgH;
    if (area < frameArea * 0.08 || area > frameArea * 0.96) return false;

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
      if (angle < 40 || angle > 140) return false;
    }

    const wTop = dist(q[0], q[1]);
    const wBot = dist(q[3], q[2]);
    const hLeft = dist(q[0], q[3]);
    const hRight = dist(q[1], q[2]);
    const topBotRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
    const leftRightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
    if (topBotRatio < 0.45 || leftRightRatio < 0.45) return false;

    const avgW = (wTop + wBot) * 0.5;
    const avgH = (hLeft + hRight) * 0.5;
    const aspect = Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH));
    if (aspect > 2.8) return false;

    return true;
  }

  /**
   * 2D 점 집합(가중치 포함)에 직교 최소제곱 직선(nx*x + ny*y + c = 0, |n|=1)을 적합한다.
   */
  function fitWeightedLine(weightedPts) {
    let wSum = 0;
    let mx = 0;
    let my = 0;
    for (const p of weightedPts) {
      wSum += p.w;
      mx += p.x * p.w;
      my += p.y * p.w;
    }
    if (wSum <= 0) return null;
    mx /= wSum;
    my /= wSum;

    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (const p of weightedPts) {
      const dx = p.x - mx;
      const dy = p.y - my;
      cxx += dx * dx * p.w;
      cyy += dy * dy * p.w;
      cxy += dx * dy * p.w;
    }
    // 주방향(직선 방향) 각도 theta -> 법선은 (-sin, cos)
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const nx = -Math.sin(theta);
    const ny = Math.cos(theta);
    const c = -(nx * mx + ny * my);
    return { nx, ny, c };
  }

  function intersectLines(l1, l2) {
    const det = l1.nx * l2.ny - l1.ny * l2.nx;
    if (Math.abs(det) < 0.18) return null;
    const x = (l1.ny * l2.c - l2.ny * l1.c) / det;
    const y = (l2.nx * l1.c - l1.nx * l2.c) / det;
    return { x, y };
  }

  /**
   * 윤곽선에 빛 반사 꼬리나 겹친 용지 단차가 붙어 approxPolyDP가 깨질 때,
   * 실제 윤곽선 픽셀들을 4개 면으로 분류하고 2단계 이상치 제거 직선 적합(IRLS)으로
   * 원래 종이의 정확한 4변과 4꼭짓점을 복원한다.
   */
  function fitQuadFromContourLines(cv, contour, imgW, imgH) {
    const peri = cv.arcLength(contour, true);
    if (peri < 80) return null;

    // 1) CHAIN_APPROX_SIMPLE 윤곽선 세그먼트를 균일 간격(약 2px)으로 리샘플링
    //    (직선 변이 2점으로 압축되어 작은 돌출부/노치에 가중치가 밀리는 현상 방지)
    const rawCount = contour.rows;
    if (rawCount < 4) return null;
    const cPts = [];
    const stepPx = Math.max(2, peri / 360);
    for (let i = 0; i < rawCount; i += 1) {
      const x1 = contour.data32S[i * 2];
      const y1 = contour.data32S[i * 2 + 1];
      const ni = (i + 1) % rawCount;
      const x2 = contour.data32S[ni * 2];
      const y2 = contour.data32S[ni * 2 + 1];
      const segLen = Math.hypot(x2 - x1, y2 - y1);
      const steps = Math.max(1, Math.round(segLen / stepPx));
      for (let s = 0; s < steps; s += 1) {
        const t = s / steps;
        cPts.push({ x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t });
      }
    }
    if (cPts.length < 24) return null;

    let cx = 0;
    let cy = 0;
    for (const p of cPts) {
      cx += p.x;
      cy += p.y;
    }
    cx /= cPts.length;
    cy /= cPts.length;

    // 2) 주축(u, v) 계산
    let cxx = 0;
    let cyy = 0;
    let cxy = 0;
    for (const p of cPts) {
      const dx = p.x - cx;
      const dy = p.y - cy;
      cxx += dx * dx;
      cyy += dy * dy;
      cxy += dx * dy;
    }
    const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
    const axisUx = Math.cos(theta);
    const axisUy = Math.sin(theta);
    const axisVx = -axisUy;
    const axisVy = axisUx;

    // 3) 각 윤곽선 점의 국소 접선 방향과 중심 대비 위치로 4개 면 버킷(+v, -v, +u, -u) 분류
    const buckets = [[], [], [], []];
    const n = cPts.length;
    const span = Math.max(2, Math.min(5, Math.floor(n / 40)));
    for (let i = 0; i < n; i += 1) {
      const prev = cPts[(i - span + n) % n];
      const next = cPts[(i + span) % n];
      const tx = next.x - prev.x;
      const ty = next.y - prev.y;
      const tLen = Math.hypot(tx, ty);
      if (tLen < 2) continue;
      const dux = tx / tLen;
      const duy = ty / tLen;
      const dotU = Math.abs(dux * axisUx + duy * axisUy);
      const dotV = Math.abs(dux * axisVx + duy * axisVy);
      const p = cPts[i];
      const relX = p.x - cx;
      const relY = p.y - cy;
      if (dotU >= 0.82 && dotU >= dotV) {
        const projV = relX * axisVx + relY * axisVy;
        buckets[projV >= 0 ? 0 : 1].push({ x: p.x, y: p.y, proj: projV });
      } else if (dotV >= 0.82) {
        const projU = relX * axisUx + relY * axisUy;
        buckets[projU >= 0 ? 2 : 3].push({ x: p.x, y: p.y, proj: projU });
      }
    }
    if (buckets.some((b) => b.length < 6)) return null;

    // 4) 각 버킷에서 중앙값(median) 투영 거리 근처의 인라이어만 골라 2단계 직선 적합 (빛반사 꼬리/노치 완전 제거)
    const lines = [];
    for (let bIdx = 0; bIdx < 4; bIdx += 1) {
      const bucket = buckets[bIdx];
      const projs = bucket.map((p) => p.proj).sort((a, b) => a - b);
      // 바깥쪽 돌출부(꼬리)를 피하기 위해 상위 55~75% 대신 중앙값(50%) 사용
      const medProj = projs[Math.floor(projs.length * 0.5)];
      const band1 = bucket
        .filter((p) => Math.abs(p.proj - medProj) <= 10)
        .map((p) => ({ x: p.x, y: p.y, w: 1 }));
      if (band1.length < 5) return null;

      let line = fitWeightedLine(band1);
      if (!line) return null;

      // 2차 정밀 적합: 직선으로부터 2.5px 이내 픽셀만 유지
      const band2 = bucket
        .filter((p) => Math.abs(line.nx * p.x + line.ny * p.y + line.c) <= 2.5)
        .map((p) => ({ x: p.x, y: p.y, w: 1 }));
      if (band2.length >= 5) {
        line = fitWeightedLine(band2) || line;
      }
      lines.push(line);
    }

    // 4개 교점: (+v ∩ -u), (+v ∩ +u), (-v ∩ +u), (-v ∩ -u)
    const rawPts = [
      intersectLines(lines[0], lines[3]),
      intersectLines(lines[0], lines[2]),
      intersectLines(lines[1], lines[2]),
      intersectLines(lines[1], lines[3]),
    ];
    if (rawPts.some((p) => !p)) return null;

    const marginX = imgW * 0.04;
    const marginY = imgH * 0.04;
    for (const p of rawPts) {
      if (p.x < -marginX || p.x > imgW - 1 + marginX || p.y < -marginY || p.y > imgH - 1 + marginY) {
        return null;
      }
    }
    const clamped = rawPts.map((p) => ({
      x: Math.max(0, Math.min(imgW - 1, p.x)),
      y: Math.max(0, Math.min(imgH - 1, p.y)),
    }));
    const ordered = orderCorners(clamped);
    if (!isValidQuad(ordered, imgW, imgH)) return null;
    return ordered;
  }

  /**
   * 이진 마스크에서 유효한 문서 사각형 후보 목록을 추출한다 (approxPolyDP + 4직선 교점 복원).
   */
  function extractQuadCandidatesFromBinary(cv, binaryMat, imgW, imgH, methodTag, outList) {
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    const frameArea = imgW * imgH;

    try {
      // v5: RETR_LIST로 바깥 윤곽선 안쪽 경계(겹친 용지 위 맨 위 문서, 인접 종이와 닿은 문서)도 후보로 만든다.
      cv.findContours(binaryMat, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      const items = [];
      for (let i = 0; i < contours.size(); i += 1) {
        const c = contours.get(i);
        const area = cv.contourArea(c);
        c.delete();
        if (area >= frameArea * 0.08 && area <= frameArea * 0.96) {
          items.push({ idx: i, area });
        }
      }
      items.sort((a, b) => b.area - a.area);

      const maxCheck = Math.min(items.length, 8);
      for (let k = 0; k < maxCheck; k += 1) {
        const contour = contours.get(items[k].idx);
        const peri = cv.arcLength(contour, true);
        let foundApprox = false;

        try {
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
                  outList.push({ corners: ordered, method: methodTag });
                  foundApprox = true;
                  break;
                }
              }
            } finally {
              approx.delete();
            }
          }

          // 빛 반사 꼬리·겹친 용지 단차에 강한 4직선 교점 후보도 함께 생성
          const lineQuad = fitQuadFromContourLines(cv, contour, imgW, imgH);
          if (lineQuad) {
            outList.push({ corners: lineQuad, method: foundApprox ? `${methodTag}-line` : `${methodTag}-fit` });
          }
        } finally {
          contour.delete();
        }
      }
    } finally {
      contours.delete();
      hierarchy.delete();
    }
  }

  /**
   * 후보 사각형의 품질 점수 계산:
   * - 화면 가장자리 접촉(책상 전체·잘린 모니터) 감점/거부
   * - 4변 수직 방향 경계 대비(실제 테두리 존재 여부)
   * - 내부 종이 특성(밝기·낮은 채도) vs 외부 배경 분리도
   * - 형태 타당성(내각·대변 비율·적정 면적)
   * - 직전 프레임 추적 사각형과의 연속성(IoU 보너스)
   */
  function scoreCandidateQuad(quad, ctx) {
    const { w, h, grayData, whiteData, rgbData, channels, prevCorners } = ctx;
    const areaRatio = quadArea(quad) / (w * h);
    if (areaRatio < 0.085 || areaRatio > 0.91) return -1;

    // 1) 화면 가장자리 접촉 검사 (네 모서리가 모두 보이는 문서 우선, 책상·잘린 화면 거부)
    const edgeMargin = Math.max(3, Math.round(Math.min(w, h) * 0.014));
    const onLeft = (p) => p.x <= edgeMargin;
    const onRight = (p) => p.x >= w - 1 - edgeMargin;
    const onTop = (p) => p.y <= edgeMargin;
    const onBot = (p) => p.y >= h - 1 - edgeMargin;

    let clippedCorners = 0;
    for (const p of quad) {
      if (onLeft(p) || onRight(p) || onTop(p) || onBot(p)) clippedCorners += 1;
    }
    let clippedEdges = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      if (
        (onLeft(a) && onLeft(b)) ||
        (onRight(a) && onRight(b)) ||
        (onTop(a) && onTop(b)) ||
        (onBot(a) && onBot(b))
      ) {
        clippedEdges += 1;
      }
    }
    if (clippedCorners >= 3 || clippedEdges >= 2) return -1;

    // 2) 내각·대변 비율 점수
    let maxAngleDev = 0;
    for (let i = 0; i < 4; i += 1) {
      const prev = quad[(i + 3) % 4];
      const curr = quad[i];
      const next = quad[(i + 1) % 4];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);
      const cos = (v1x * v2x + v1y * v2y) / Math.max(1e-6, len1 * len2);
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      const dev = Math.abs(angle - 90);
      if (dev > maxAngleDev) maxAngleDev = dev;
    }
    if (maxAngleDev > 48) return -1;

    const wTop = dist(quad[0], quad[1]);
    const wBot = dist(quad[3], quad[2]);
    const hLeft = dist(quad[0], quad[3]);
    const hRight = dist(quad[1], quad[2]);
    const topBotRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
    const leftRightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);

    // 3) 4변 경계 대비 + 정밀 밀착도(±3px) + 외부 배경 샘플링
    let supportedSides = 0;
    let totalSupportRatio = 0;
    let totalTightRatio = 0;
    let outGraySum = 0;
    let outWhiteSum = 0;
    let outCount = 0;
    const tightInOff = 3;
    const tightOutOff = 4;
    const wideInOff = 6;
    const wideOutOff = 9;
    const samplesPerSide = 12;

    for (let s = 0; s < 4; s += 1) {
      const a = quad[s];
      const b = quad[(s + 1) % 4];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const len = Math.hypot(ex, ey);
      if (len < 10) continue;
      // 시계방향 [TL, TR, BR, BL]에서 내부 법선=(-ey, ex)/len, 외부 법선=(ey, -ex)/len
      const inNx = -ey / len;
      const inNy = ex / len;
      const outNx = -inNx;
      const outNy = -inNy;

      let validPts = 0;
      let edgeHits = 0;
      let tightHits = 0;
      for (let k = 0; k < samplesPerSide; k += 1) {
        const t = 0.1 + (0.8 * k) / (samplesPerSide - 1);
        const px = a.x + ex * t;
        const py = a.y + ey * t;
        const ix = Math.round(px + inNx * wideInOff);
        const iy = Math.round(py + inNy * wideInOff);
        const ox = Math.round(px + outNx * wideOutOff);
        const oy = Math.round(py + outNy * wideOutOff);
        if (ix < 0 || ix >= w || iy < 0 || iy >= h || ox < 0 || ox >= w || oy < 0 || oy >= h) {
          continue;
        }
        validPts += 1;
        const iIdx = iy * w + ix;
        const oIdx = oy * w + ox;
        const gIn = grayData[iIdx];
        const gOut = grayData[oIdx];
        const wIn = whiteData ? whiteData[iIdx] : gIn;
        const wOut = whiteData ? whiteData[oIdx] : gOut;
        outGraySum += gOut;
        outWhiteSum += wOut;
        outCount += 1;
        if (Math.abs(gIn - gOut) >= 15 || wIn - wOut >= 15) {
          edgeHits += 1;
        }

        // 실제 테두리 바로 양옆(안쪽 3px vs 바깥쪽 4px)의 급격한 경계 확인
        const tix = Math.max(0, Math.min(w - 1, Math.round(px + inNx * tightInOff)));
        const tiy = Math.max(0, Math.min(h - 1, Math.round(py + inNy * tightInOff)));
        const tox = Math.max(0, Math.min(w - 1, Math.round(px + outNx * tightOutOff)));
        const toy = Math.max(0, Math.min(h - 1, Math.round(py + outNy * tightOutOff)));
        const tiIdx = tiy * w + tix;
        const toIdx = toy * w + tox;
        const tgIn = grayData[tiIdx];
        const tgOut = grayData[toIdx];
        const twIn = whiteData ? whiteData[tiIdx] : tgIn;
        const twOut = whiteData ? whiteData[toIdx] : tgOut;
        if (Math.abs(tgIn - tgOut) >= 14 || twIn - twOut >= 14) {
          tightHits += 1;
        }
      }
      const ratio = validPts >= 4 ? edgeHits / validPts : 0;
      const tRatio = validPts >= 4 ? tightHits / validPts : 0;
      totalSupportRatio += ratio;
      totalTightRatio += tRatio;
      if (validPts >= 4 && ratio >= 0.45 && tRatio >= 0.35) supportedSides += 1;
    }

    if (supportedSides < 3 || outCount < 12) return -1;

    // 4) 내부 5x5 그리드 샘플링 (종이 밝기·채도·배경 분리도)
    const [tl, tr, br, bl] = quad;
    let inGraySum = 0;
    let inWhiteSum = 0;
    let inChromaSum = 0;
    let inCount = 0;
    for (let gy = 0; gy < 5; gy += 1) {
      const v = 0.15 + gy * 0.175;
      for (let gx = 0; gx < 5; gx += 1) {
        const u = 0.15 + gx * 0.175;
        const topX = tl.x + (tr.x - tl.x) * u;
        const topY = tl.y + (tr.y - tl.y) * u;
        const botX = bl.x + (br.x - bl.x) * u;
        const botY = bl.y + (br.y - bl.y) * u;
        const sx = Math.max(0, Math.min(w - 1, Math.round(topX + (botX - topX) * v)));
        const sy = Math.max(0, Math.min(h - 1, Math.round(topY + (botY - topY) * v)));
        const idx = sy * w + sx;
        inGraySum += grayData[idx];
        inWhiteSum += whiteData ? whiteData[idx] : grayData[idx];
        if (rgbData && channels >= 3) {
          const p = idx * channels;
          const r = rgbData[p];
          const g = rgbData[p + 1];
          const b = rgbData[p + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          inChromaSum += mx - mn;
        }
        inCount += 1;
      }
    }

    const inMeanGray = inGraySum / inCount;
    const inMeanWhite = inWhiteSum / inCount;
    const inMeanChroma = inChromaSum / inCount;
    const outMeanGray = outGraySum / outCount;
    const outMeanWhite = outWhiteSum / outCount;

    const whiteGain = inMeanWhite - outMeanWhite;
    const grayGain = inMeanGray - outMeanGray;

    // 나무 책상 등 어둡고 채도가 높은 영역을 종이로 오인하는 경우 차단
    if (channels >= 3 && inMeanGray < 145 && inMeanChroma > 30 && whiteGain < 20) return -1;
    if (inMeanGray < 95 && Math.abs(grayGain) < 25) return -1;
    // 외부보다 어두운 그림자/빈 영역 거부 (흰 책상 위 흰 종이는 contrast ~0 가능하므로 -12 여유)
    if (whiteGain < -12 && grayGain < -12) return -1;

    const edgeScore = totalSupportRatio / 4;
    const tightEdgeScore = totalTightRatio / 4;
    const contrastScore = Math.max(0, Math.min(1.15, Math.max(whiteGain, grayGain * 0.85) / 85));
    const whitenessScore = Math.max(0, Math.min(1.0, (inMeanWhite - 55) / 135));
    const angleQuality = Math.max(0, 1 - Math.max(0, maxAngleDev - 12) / 42);
    const symQuality = 0.5 * (topBotRatio + leftRightRatio);
    const shapeScore = 0.6 * angleQuality + 0.4 * symQuality;

    let areaAdjust = 0.08;
    if (areaRatio > 0.72) {
      areaAdjust = 0.08 - (areaRatio - 0.72) * 2.2;
    } else if (areaRatio < 0.16) {
      areaAdjust = 0.08 - (0.16 - areaRatio) * 1.8;
    }

    let borderPenalty = 0;
    if (clippedCorners === 1) borderPenalty -= 0.12;
    else if (clippedCorners === 2) borderPenalty -= 0.28;
    if (clippedEdges === 1) borderPenalty -= 0.22;

    let priorBonus = 0;
    if (prevCorners) {
      const iou = quadIoU(quad, prevCorners);
      if (iou > 0.70) {
        priorBonus = 0.22 * ((iou - 0.70) / 0.30);
      }
    }

    const totalScore =
      edgeScore * 0.22 +
      tightEdgeScore * 0.24 +
      contrastScore * 0.24 +
      whitenessScore * 0.14 +
      shapeScore * 0.16 +
      areaAdjust +
      borderPenalty +
      priorBonus;

    return totalScore;
  }

  /**
   * OpenCV cv.Mat에서 문서 4꼭짓점을 탐지한다.
   * 종이 색 사전 정보(밝기+저채도 whiteness) + 회색조 다중 임계 + Canny + 4직선 교점 후보를
   * 종합 점수화해 책상·빛반사·잘린 화면 오탐을 억제하고, options.prevCorners가 있으면 추적 연속성을 반영한다.
   * 반환값: { corners: [TL, TR, BR, BL], method, score, elapsedMs } 또는 { corners: null, ... }
   */
  /**
   * v5 앙상블 검증: ML 사각형(srcMat 좌표)을 고전 점수기(종이 밝기·저채도·4변 경계 대비)로 다시 채점한다.
   * 모니터 화면처럼 ML이 문서로 착각한 사각형을 거르는 데 쓴다. 반환: 점수 (-1 = 거부)
   */
  function scoreQuadOnMat(cv, srcMat, quad, options) {
    const opts = options || {};
    const maxDim = opts.maxDim || 320;
    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const w = Math.max(1, Math.round(origW * scale));
    const h = Math.max(1, Math.round(origH * scale));
    const small = new cv.Mat();
    const gray = new cv.Mat();
    try {
      if (scale < 1) cv.resize(srcMat, small, new cv.Size(w, h), 0, 0, cv.INTER_AREA);
      else srcMat.copyTo(small);
      const channels = small.channels();
      if (channels === 4) cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      else if (channels === 3) cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      else small.copyTo(gray);
      let whiteData = null;
      if (channels >= 3) {
        const sData = small.data;
        whiteData = new Uint8Array(w * h);
        for (let i = 0, p = 0; i < w * h; i += 1, p += channels) {
          const r = sData[p];
          const g = sData[p + 1];
          const b = sData[p + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const v = mn - (mx - mn) * 0.55;
          whiteData[i] = v > 0 ? (v > 255 ? 255 : v | 0) : 0;
        }
      }
      const q = quad.map((p) => ({ x: p.x * scale, y: p.y * scale }));
      return scoreCandidateQuad(q, {
        w,
        h,
        grayData: gray.data,
        whiteData,
        rgbData: channels >= 3 ? small.data : null,
        channels,
        prevCorners: null,
      });
    } finally {
      small.delete();
      gray.delete();
    }
  }

  // 저대비 예외는 종이와 주변이 모두 밝고 중성적인 경우에만 적용한다.
  // 예측 변에서 떨어진 쌍을 비교해 모델의 좌표 오차를 흡수하고, 검은 베젤은 제외한다.
  function scoreMlPaperOnMat(cv, srcMat, quad, prob, clippedCorners) {
    const score = scoreQuadOnMat(cv, srcMat, quad);
    if (score >= ML_PAPER_MIN || prob < 0.95 || clippedCorners > 0) return { score, lowContrast: false };

    const w = srcMat.cols;
    const h = srcMat.rows;
    const channels = srcMat.channels();
    const data = srcMat.data;
    const inset = Math.min(w, h) * 0.05;
    const levels = [];
    const center = quad.reduce((p, q) => ({ x: p.x + q.x / 4, y: p.y + q.y / 4 }), { x: 0, y: 0 });
    const lightness = (x, y) => {
      if (x < 0 || y < 0 || x >= w || y >= h) return -1;
      const i = (y * w + x) * channels;
      if (channels < 3) return data[i];
      const low = Math.min(data[i], data[i + 1], data[i + 2]);
      const high = Math.max(data[i], data[i + 1], data[i + 2]);
      return high - low <= 24 ? low : -1;
    };
    for (let i = 0; i < 4; i += 1) {
      const a = quad[i];
      const b = quad[(i + 1) % 4];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      const direction = dx * (center.y - a.y) - dy * (center.x - a.x) > 0 ? 1 : -1;
      const nx = (-dy / len) * inset * direction;
      const ny = (dx / len) * inset * direction;
      const gains = [];
      const bezelHits = [0, 0, 0, 0];
      for (let j = 1; j <= 9; j += 1) {
        const t = j / 10;
        const x = a.x + dx * t;
        const y = a.y + dy * t;
        const inside = lightness(Math.round(x + nx), Math.round(y + ny));
        const outside = lightness(Math.round(x - nx), Math.round(y - ny));
        if (inside >= 195 && outside >= 195 && Math.abs(inside - outside) <= 28) gains.push(inside - outside);
        bezelHits.forEach((_, k) => {
          const offset = (k + 1) * 0.17;
          const bx = Math.round(x - nx * offset);
          const by = Math.round(y - ny * offset);
          if (bx < 0 || bx >= w || by < 0 || by >= h) return;
          const p = (by * w + bx) * channels;
          const max = channels >= 3 ? Math.max(data[p], data[p + 1], data[p + 2]) : data[p];
          if (max < 135) bezelHits[k] += 1;
        });
      }
      if (gains.length < 6 || bezelHits.some((hits) => hits >= 6)) return { score, lowContrast: false };
      gains.sort((a, b) => a - b);
      levels.push(gains[Math.floor(gains.length / 2)]);
    }
    return { score, lowContrast: levels.filter((v) => v >= 4).length >= 2 && levels.every((v) => v >= -4) };
  }

  function detectCornersFromMat(cv, srcMat, options) {
    const opts = options || {};
    const maxDim = opts.detectMaxDim || 480;
    const minScore = opts.minScore ?? 0.62;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const origW = srcMat.cols;
    const origH = srcMat.rows;
    const scale = Math.min(1, maxDim / Math.max(origW, origH));
    const smallW = Math.max(1, Math.round(origW * scale));
    const smallH = Math.max(1, Math.round(origH * scale));

    const prevCornersSmall =
      opts.prevCorners && opts.prevCorners.length === 4
        ? opts.prevCorners.map((p) => ({ x: p.x * scale, y: p.y * scale }))
        : null;

    const small = new cv.Mat();
    const gray = new cv.Mat();
    const closed = new cv.Mat();
    const blurred = new cv.Mat();
    // v5: 7x7x2 닫힘은 좁은 틈을 메워 인접 종이를 병합했다. 3x3x1로 줄인다.
    const kernelClose = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
    const kernelOpenMed = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(13, 13));
    const kernelOpenSm = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9));
    const kernelDilate = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));

    let whiteMat = null;
    let whiteClosed = null;
    let whiteBlurred = null;

    try {
      if (scale < 1) {
        cv.resize(srcMat, small, new cv.Size(smallW, smallH), 0, 0, cv.INTER_AREA);
      } else {
        srcMat.copyTo(small);
      }

      const channels = small.channels();
      if (channels === 4) {
        cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
      } else if (channels === 3) {
        cv.cvtColor(small, gray, cv.COLOR_RGB2GRAY);
      } else {
        small.copyTo(gray);
      }

      const candidates = [];

      // 1) 종이 색 사전 정보(Whiteness = min(R,G,B) - 0.55 * chroma): 나무 책상·따뜻한 조명 반사 분리
      if (channels >= 3) {
        whiteMat = new cv.Mat(smallH, smallW, cv.CV_8UC1);
        const sData = small.data;
        const wData = whiteMat.data;
        const totalPx = smallW * smallH;
        for (let i = 0, p = 0; i < totalPx; i += 1, p += channels) {
          const r = sData[p];
          const g = sData[p + 1];
          const b = sData[p + 2];
          const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
          const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
          const v = mn - (mx - mn) * 0.55;
          wData[i] = v > 0 ? (v > 255 ? 255 : v | 0) : 0;
        }

        whiteClosed = new cv.Mat();
        whiteBlurred = new cv.Mat();
        cv.morphologyEx(whiteMat, whiteClosed, cv.MORPH_CLOSE, kernelClose, new cv.Point(-1, -1), 1);
        cv.GaussianBlur(whiteClosed, whiteBlurred, new cv.Size(5, 5), 0);

        const wOtsu = new cv.Mat();
        const wOpen = new cv.Mat();
        try {
          const wThresh = cv.threshold(whiteBlurred, wOtsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
          // 모폴로지 열림으로 빛 반사 꼬리(얇은 돌출부) 제거
          cv.morphologyEx(wOtsu, wOpen, cv.MORPH_OPEN, kernelOpenMed);
          extractQuadCandidatesFromBinary(cv, wOpen, smallW, smallH, 'white-otsu', candidates);

          // 어두운 배경이 Otsu 임계값을 낮춘 경우 대비: 상향 임계 후보 추가
          const hiThresh = Math.min(220, Math.round(wThresh + 22));
          if (hiThresh > wThresh + 5 && hiThresh < 235) {
            cv.threshold(whiteBlurred, wOtsu, hiThresh, 255, cv.THRESH_BINARY);
            cv.morphologyEx(wOtsu, wOpen, cv.MORPH_OPEN, kernelOpenSm);
            extractQuadCandidatesFromBinary(cv, wOpen, smallW, smallH, 'white-hi', candidates);
          }
        } finally {
          wOtsu.delete();
          wOpen.delete();
        }
      }

      // 2) 회색조 Otsu + 열림 (유색 용지·어두운 배경 대응)
      cv.morphologyEx(gray, closed, cv.MORPH_CLOSE, kernelClose, new cv.Point(-1, -1), 1);
      cv.GaussianBlur(closed, blurred, new cv.Size(5, 5), 0);

      const gOtsu = new cv.Mat();
      const gOpen = new cv.Mat();
      try {
        const gThresh = cv.threshold(blurred, gOtsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
        cv.morphologyEx(gOtsu, gOpen, cv.MORPH_OPEN, kernelOpenSm);
        extractQuadCandidatesFromBinary(cv, gOpen, smallW, smallH, 'otsu', candidates);

        const gHi = Math.min(228, Math.round(gThresh + 24));
        if (gHi > gThresh + 5 && gHi < 235) {
          cv.threshold(blurred, gOtsu, gHi, 255, cv.THRESH_BINARY);
          cv.morphologyEx(gOtsu, gOpen, cv.MORPH_OPEN, kernelOpenSm);
          extractQuadCandidatesFromBinary(cv, gOpen, smallW, smallH, 'otsu-hi', candidates);
        }
      } finally {
        gOtsu.delete();
        gOpen.delete();
      }

      // 3) Canny 엣지 + 팽창 (밝은 책상 위 흰 종이 대응)
      const edges = new cv.Mat();
      const dilated = new cv.Mat();
      try {
        cv.Canny(blurred, edges, 45, 140);
        cv.dilate(edges, dilated, kernelDilate, new cv.Point(-1, -1), 2);
        extractQuadCandidatesFromBinary(cv, dilated, smallW, smallH, 'canny', candidates);
      } finally {
        edges.delete();
        dilated.delete();
      }

      // 4) 모든 후보를 종합 점수화해 최고 후보 선택 (중복 후보 제거)
      const scoreCtx = {
        w: smallW,
        h: smallH,
        grayData: gray.data,
        whiteData: whiteMat ? whiteMat.data : null,
        rgbData: channels >= 3 ? small.data : null,
        channels,
        prevCorners: prevCornersSmall,
      };

      let bestQuad = null;
      let bestMethod = null;
      let bestScore = minScore;
      const seen = [];

      for (const cand of candidates) {
        let dup = false;
        for (const s of seen) {
          let maxD = 0;
          for (let i = 0; i < 4; i += 1) {
            const d = dist(cand.corners[i], s[i]);
            if (d > maxD) maxD = d;
          }
          if (maxD < 4) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        seen.push(cand.corners);

        const sc = scoreCandidateQuad(cand.corners, scoreCtx);
        if (sc > bestScore) {
          bestScore = sc;
          bestQuad = cand.corners;
          bestMethod = cand.method;
        }
      }

      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      if (!bestQuad) return { corners: null, method: null, score: 0, elapsedMs };

      const inv = 1 / scale;
      const fullCorners = bestQuad.map((p) => ({
        x: Math.max(0, Math.min(origW - 1, p.x * inv)),
        y: Math.max(0, Math.min(origH - 1, p.y * inv)),
      }));
      return { corners: fullCorners, method: bestMethod, score: Number(bestScore.toFixed(3)), elapsedMs };
    } finally {
      small.delete();
      gray.delete();
      closed.delete();
      blurred.delete();
      kernelClose.delete();
      kernelOpenMed.delete();
      kernelOpenSm.delete();
      kernelDilate.delete();
      if (whiteMat) whiteMat.delete();
      if (whiteClosed) whiteClosed.delete();
      if (whiteBlurred) whiteBlurred.delete();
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
   * 실시간 카메라 프레임 간 모서리 추적기:
   * - 속도 적응 지수 이동 평균(EMA) + 미세 떨림 불감대(deadzone)
   * - 큰 변화(IoU 급감 / 점프)는 N프레임 연속 확인 후 전환 (히스테리시스, 1프레임 오탐 차단)
   * - 안정 시 'locked' 상태로 테두리 고정 (잠금 상태에서만 자동 촬영)
   * - 일시적 검출 실패 시 missLimit 프레임 동안 직전 좌표 유지 (깜빡임 방지)
   */
  class CornerTracker {
    constructor(options) {
      const opts = options || {};
      this.alphaSlow = opts.alphaSlow ?? 0.16;
      this.alphaMed = opts.alphaMed ?? 0.28;
      this.alphaFast = opts.alphaFast ?? 0.58;
      this.deadzoneRatio = opts.deadzoneRatio ?? 0.0055;
      this.lockDeadzoneRatio = opts.lockDeadzoneRatio ?? 0.013;
      this.lockBreakRatio = opts.lockBreakRatio ?? 0.028;
      this.lockBreakFrames = opts.lockBreakFrames ?? 2;
      this.jumpThresholdRatio = opts.jumpThresholdRatio ?? 0.11;
      this.jumpIouThreshold = opts.jumpIouThreshold ?? 0.72;
      this.switchConfirmFrames = opts.switchConfirmFrames ?? 3;
      this.stableThresholdRatio = opts.stableThresholdRatio ?? 0.015;
      this.stableFramesRequired = opts.stableFramesRequired ?? 7;
      this.missLimit = opts.missLimit ?? 6;
      this.reset();
    }

    reset() {
      this.current = null;
      this.stableCount = 0;
      this.seenCount = 0;
      this.missCount = 0;
      this.locked = false;
      this.lockBreakCount = 0;
      this.pendingCandidate = null;
      this.pendingCount = 0;
    }

    _cloneQuad(q) {
      return q ? q.map((p) => ({ x: p.x, y: p.y })) : null;
    }

    _quadDiffStats(a, b) {
      let maxShift = 0;
      let sumShift = 0;
      for (let i = 0; i < 4; i += 1) {
        const s = dist(a[i], b[i]);
        if (s > maxShift) maxShift = s;
        sumShift += s;
      }
      return { maxShift, meanShift: sumShift / 4 };
    }

    update(detectedCorners, frameW, frameH) {
      if (!detectedCorners || detectedCorners.length !== 4) {
        this.missCount += 1;
        this.pendingCandidate = null;
        this.pendingCount = 0;
        const effectiveMissLimit = this.seenCount <= 1 ? 1 : this.missLimit;
        if (this.missCount >= 3) {
          this.locked = false;
          this.stableCount = Math.max(0, this.stableCount - 2);
        }
        if (this.missCount >= effectiveMissLimit) {
          this.current = null;
          this.stableCount = 0;
          this.seenCount = 0;
          this.locked = false;
          this.lockBreakCount = 0;
        }
        return {
          corners: this.current,
          detected: false,
          stableCount: this.stableCount,
          isStable: this.locked,
          isLocked: this.locked,
          state: this.current ? (this.locked ? 'locked' : 'tracking') : 'searching',
          stableRatio: Math.min(1, this.stableCount / this.stableFramesRequired),
        };
      }

      this.missCount = 0;
      this.seenCount += 1;
      const diag = Math.max(1, Math.hypot(frameW, frameH));

      if (!this.current) {
        this.current = this._cloneQuad(detectedCorners);
        this.stableCount = 1;
        this.locked = false;
        this.lockBreakCount = 0;
        this.pendingCandidate = null;
        this.pendingCount = 0;
      } else {
        const { maxShift, meanShift } = this._quadDiffStats(this.current, detectedCorners);
        const shiftRatio = maxShift / diag;
        const meanRatio = meanShift / diag;
        const iou = quadIoU(this.current, detectedCorners);

        const isLargeJump = shiftRatio > this.jumpThresholdRatio || iou < this.jumpIouThreshold;
        if (isLargeJump) {
          // 히스테리시스: 큰 변화는 switchConfirmFrames 연속 확인 시에만 전환 (단발성 오탐 차단)
          if (this.pendingCandidate) {
            const pDiff = this._quadDiffStats(this.pendingCandidate, detectedCorners);
            if (pDiff.maxShift <= diag * 0.08) {
              this.pendingCount += 1;
              // 새 후보 평균화
              for (let i = 0; i < 4; i += 1) {
                this.pendingCandidate[i] = {
                  x: this.pendingCandidate[i].x * 0.5 + detectedCorners[i].x * 0.5,
                  y: this.pendingCandidate[i].y * 0.5 + detectedCorners[i].y * 0.5,
                };
              }
            } else {
              this.pendingCandidate = this._cloneQuad(detectedCorners);
              this.pendingCount = 1;
            }
          } else {
            this.pendingCandidate = this._cloneQuad(detectedCorners);
            this.pendingCount = 1;
          }

          if (this.pendingCount >= this.switchConfirmFrames) {
            this.current = this._cloneQuad(this.pendingCandidate);
            this.pendingCandidate = null;
            this.pendingCount = 0;
            this.locked = false;
            this.lockBreakCount = 0;
            this.stableCount = 1;
          } else {
            // 전환 확정 전에는 직전 사각형을 유지하되 잠금 안정도는 보수적으로 처리
            this.lockBreakCount += 1;
            if (this.lockBreakCount >= this.switchConfirmFrames) {
              this.locked = false;
              this.stableCount = 0;
            }
          }
        } else {
          this.pendingCandidate = null;
          this.pendingCount = 0;

          if (this.locked) {
            // 잠금 상태: 미세 흔들림은 완전 고정, 확실한 이동이 연속 발생하면 잠금 해제
            if (shiftRatio < this.lockDeadzoneRatio && meanRatio < this.lockDeadzoneRatio * 0.72) {
              this.lockBreakCount = 0;
              // 아주 느린 미세 드리프트 보정(눈에 띄지 않는 수준)
              if (meanRatio > this.deadzoneRatio) {
                const tinyAlpha = 0.04;
                for (let i = 0; i < 4; i += 1) {
                  this.current[i] = {
                    x: this.current[i].x * (1 - tinyAlpha) + detectedCorners[i].x * tinyAlpha,
                    y: this.current[i].y * (1 - tinyAlpha) + detectedCorners[i].y * tinyAlpha,
                  };
                }
              }
              this.stableCount = Math.min(this.stableFramesRequired + 4, this.stableCount + 1);
            } else if (shiftRatio >= this.lockBreakRatio || iou < 0.86) {
              this.lockBreakCount += 1;
              if (this.lockBreakCount >= this.lockBreakFrames) {
                this.locked = false;
                this.lockBreakCount = 0;
                this.stableCount = 0;
                for (let i = 0; i < 4; i += 1) {
                  this.current[i] = {
                    x: this.current[i].x * (1 - this.alphaFast) + detectedCorners[i].x * this.alphaFast,
                    y: this.current[i].y * (1 - this.alphaFast) + detectedCorners[i].y * this.alphaFast,
                  };
                }
              }
            } else {
              // 중간 미세 변화: 잠금은 유지하되 천천히 따라감
              this.lockBreakCount = 0;
              const gentle = 0.08;
              for (let i = 0; i < 4; i += 1) {
                this.current[i] = {
                  x: this.current[i].x * (1 - gentle) + detectedCorners[i].x * gentle,
                  y: this.current[i].y * (1 - gentle) + detectedCorners[i].y * gentle,
                };
              }
            }
          } else {
            // 추적(tracking) 상태: 속도 적응 EMA + 불감대
            if (shiftRatio < this.deadzoneRatio && meanRatio < this.deadzoneRatio * 0.75) {
              // 불감대 내부: 아주 약한 보정으로 떨림 차단
              const dzAlpha = 0.05;
              for (let i = 0; i < 4; i += 1) {
                this.current[i] = {
                  x: this.current[i].x * (1 - dzAlpha) + detectedCorners[i].x * dzAlpha,
                  y: this.current[i].y * (1 - dzAlpha) + detectedCorners[i].y * dzAlpha,
                };
              }
            } else {
              let alpha = this.alphaSlow;
              if (shiftRatio > 0.032) alpha = this.alphaFast;
              else if (shiftRatio > 0.014) alpha = this.alphaMed;
              for (let i = 0; i < 4; i += 1) {
                this.current[i] = {
                  x: this.current[i].x * (1 - alpha) + detectedCorners[i].x * alpha,
                  y: this.current[i].y * (1 - alpha) + detectedCorners[i].y * alpha,
                };
              }
            }

            if (shiftRatio < this.stableThresholdRatio && meanRatio < this.stableThresholdRatio * 0.7) {
              this.stableCount += 1;
              if (this.stableCount >= this.stableFramesRequired) {
                this.locked = true;
                this.lockBreakCount = 0;
              }
            } else if (shiftRatio < this.stableThresholdRatio * 1.8) {
              this.stableCount = Math.max(0, this.stableCount - 1);
            } else {
              this.stableCount = 0;
            }
          }
        }
      }

      return {
        corners: this.current,
        detected: true,
        stableCount: this.stableCount,
        isStable: this.locked,
        isLocked: this.locked,
        state: this.locked ? 'locked' : 'tracking',
        stableRatio: Math.min(1, this.stableCount / this.stableFramesRequired),
      };
    }
  }

  /**
   * v5 ML 코너 검출 결과 검증 게이트.
   * corners: 입력 영역(w×h) 좌표의 [TL, TR, BR, BL], prob: P(문서 있음).
   * 반환: { ok, reason, clippedCorners } — reason: 'low_prob' | 'shape' | 'area' | 'clipped' | null
   * - 'clipped': 2개 이상 모서리가 화면 가장자리에 붙음 (모니터·화면 밖으로 나간 문서)
   * - ok=true여도 clippedCorners=1이면 문서 일부가 화면 밖일 수 있다(자동 촬영 보류용).
   */
  function analyzeMlQuad(corners, w, h, prob, options) {
    const opts = options || {};
    const minProb = opts.minProb ?? 0.7;
    const edgeRatio = opts.edgeRatio ?? 0.015;
    if (!corners || corners.length !== 4) return { ok: false, reason: 'shape', clippedCorners: 0 };
    if (!(prob >= minProb)) return { ok: false, reason: 'low_prob', clippedCorners: 0 };

    const mx = Math.max(2, w * edgeRatio);
    const my = Math.max(2, h * edgeRatio);
    const onL = (p) => p.x <= mx;
    const onR = (p) => p.x >= w - 1 - mx;
    const onT = (p) => p.y <= my;
    const onB = (p) => p.y >= h - 1 - my;
    let clippedCorners = 0;
    for (const p of corners) if (onL(p) || onR(p) || onT(p) || onB(p)) clippedCorners += 1;

    // 볼록성: 네 꼭짓점에서 외적 부호가 같아야 한다.
    let sign = 0;
    for (let i = 0; i < 4; i += 1) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      const c = corners[(i + 2) % 4];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      const s = cross > 0 ? 1 : cross < 0 ? -1 : 0;
      if (s === 0) return { ok: false, reason: 'shape', clippedCorners };
      if (sign === 0) sign = s;
      else if (s !== sign) return { ok: false, reason: 'shape', clippedCorners };
    }
    for (let i = 0; i < 4; i += 1) {
      const prev = corners[(i + 3) % 4];
      const curr = corners[i];
      const next = corners[(i + 1) % 4];
      const v1x = prev.x - curr.x;
      const v1y = prev.y - curr.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 8 || l2 < 8) return { ok: false, reason: 'shape', clippedCorners };
      const cos = (v1x * v2x + v1y * v2y) / (l1 * l2);
      const ang = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI;
      if (ang < 50 || ang > 130) return { ok: false, reason: 'shape', clippedCorners };
    }
    const wTop = dist(corners[0], corners[1]);
    const wBot = dist(corners[3], corners[2]);
    const hL = dist(corners[0], corners[3]);
    const hR = dist(corners[1], corners[2]);
    if (Math.min(wTop, wBot) / Math.max(wTop, wBot) < 0.5) return { ok: false, reason: 'shape', clippedCorners };
    if (Math.min(hL, hR) / Math.max(hL, hR) < 0.5) return { ok: false, reason: 'shape', clippedCorners };
    const avgW = (wTop + wBot) / 2;
    const avgH = (hL + hR) / 2;
    if (Math.max(avgW, avgH) / Math.max(1, Math.min(avgW, avgH)) > 2.8) {
      return { ok: false, reason: 'shape', clippedCorners };
    }

    const areaRatio = quadArea(corners) / (w * h);
    if (areaRatio < 0.1 || areaRatio > 0.92) return { ok: false, reason: 'area', clippedCorners };
    if (clippedCorners >= 2) return { ok: false, reason: 'clipped', clippedCorners };
    return { ok: true, reason: null, clippedCorners };
  }

  // v5 ML 결과용 추적기 설정 (10~15Hz 검출 기준, 정지 후 약 0.5초 안에 잠금)
  const ML_TRACKER_OPTIONS = {
    stableThresholdRatio: 0.012,
    stableFramesRequired: 5,
    missLimit: 4,
    switchConfirmFrames: 2,
  };

  // v5 앙상블 기준: ML 사각형의 고전 종이 점수가 이보다 낮으면 버린다 (모니터 화면 차단)
  const ML_PAPER_MIN = 0.75;

  return {
    ML_TRACKER_OPTIONS,
    ML_PAPER_MIN,
    analyzeMlQuad,
    scoreQuadOnMat,
    scoreMlPaperOnMat,
    orderCorners,
    quadArea,
    quadIoU,
    isValidQuad,
    detectCornersFromMat,
    warpFromMat,
    computeSharpnessScore,
    applyUnsharpMask,
    enhanceMat,
    CornerTracker,
  };
});
