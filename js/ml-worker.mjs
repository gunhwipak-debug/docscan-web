// v5 ML 문서 코너 검출 Web Worker (module worker)
// 메시지: {type:'init'} -> {type:'ready', ms} | {type:'error', message}
//         {type:'infer', id, pixels(ArrayBuffer 224x224 RGBA)} -> {type:'result', id, coords, prob, ms}
import * as ort from '../lib/ort/ort.wasm.min.mjs';
import { createDetector } from './ml-infer.mjs';

let detector = null;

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
    } else if (msg.type === 'infer') {
      if (!detector) throw new Error('모델이 아직 준비되지 않았습니다.');
      const r = await detector.infer(new Uint8Array(msg.pixels));
      self.postMessage({ type: 'result', id: msg.id, coords: r.coords, prob: r.prob, ms: r.ms });
    }
  } catch (err) {
    self.postMessage({ type: 'error', id: msg.id, message: String((err && err.message) || err) });
  }
};
