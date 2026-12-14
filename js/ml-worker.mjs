// v5 ML 문서 코너 검출 Web Worker (module worker)
// 메시지: {type:'init'} -> {type:'ready', ms} | {type:'error', message}
//         {type:'infer', id, pixels(ArrayBuffer 224x224 RGBA)} -> {type:'result', id, coords, prob, ms}
import * as ort from '../lib/ort/ort.wasm.min.mjs';
import { createDetector } from './ml-infer.mjs';
import { createDocAligner } from './docaligner.mjs';

let detector = null;
let refiner = null;

async function warmRefiner(base) {
  try {
    const [fullOrt, response] = await Promise.all([
      import('../lib/ort/ort.wasm.min.mjs?docaligner'),
      fetch(new URL('models/docaligner_lcnet100_fp32.onnx', base)),
    ]);
    if (!response.ok) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    refiner = await createDocAligner(fullOrt, bytes, new URL('lib/ort-extra/', base).href);
    self.postMessage({ type: 'refiner', ready: true });
  } catch (_) {
    // 보조 모델을 부를 수 없는 환경에서는 LEAN 결과를 계속 사용한다.
  }
}

self.addEventListener('unhandledrejection', (ev) => {
  const reason = ev && ev.reason;
  self.postMessage({ type: 'error', message: String((reason && reason.message) || reason || '워커 비동기 오류') });
});

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  try {
    if (msg.type === 'init') {
      const t0 = performance.now();
      const base = new URL('../', import.meta.url);
      const resp = await fetch(new URL('models/doccornernet_lean.ort', base));
      if (!resp.ok) throw new Error(`모델 내려받기 실패 (${resp.status})`);
      const bytes = new Uint8Array(await resp.arrayBuffer());
      detector = await createDetector(ort, bytes, new URL('lib/ort/', base).href);
      // 첫 추론은 느리므로 한 번 미리 돌린다.
      await detector.infer(new Uint8Array(224 * 224 * 4));
      self.postMessage({ type: 'ready', ms: performance.now() - t0 });
      void warmRefiner(base);
    } else if (msg.type === 'infer') {
      if (!detector) throw new Error('모델이 아직 준비되지 않았습니다.');
      const r = await detector.infer(new Uint8Array(msg.pixels));
      let heatmap = null;
      let ms = r.ms;
      if (refiner && msg.refinePixels && r.prob >= 0.70) {
        try {
          const result = await refiner.infer(new Uint8Array(msg.refinePixels));
          heatmap = result.heatmap;
          ms += result.ms;
        } catch (_) {
          refiner = null;
          self.postMessage({ type: 'refiner', ready: false });
        }
      }
      self.postMessage(
        { type: 'result', id: msg.id, coords: r.coords, prob: r.prob, ms, heatmap },
        heatmap ? [heatmap.buffer] : []
      );
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String((err && err.message) || err) });
  }
};
