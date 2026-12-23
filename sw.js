const CACHE_NAME = 'docscan-standalone-v12.2';
const CORE_SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/scanner-engine.js',
  './js/pdf-builder.js',
  './js/store.js',
  './js/ocr-browser.js',
  './js/app.js',
  './js/ml-infer.mjs',
  './js/ml-worker.mjs',
  './js/scan-worker.js',
  './js/docaligner.mjs',
  './lib/ort/ort.wasm.min.mjs',
  './lib/ort/ort-wasm-simd-threaded.mjs',
  './lib/ort/ort-wasm-simd-threaded.wasm',
  './models/doccornernet_lean.ort',
  './lib/jscanify.js',
  './lib/opencv.js',
  './manifest.json',
  './icon.svg',
  './apple-touch-icon.png',
  './icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_SHELL)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('docscan-standalone-') && k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

function isHeavyStaticLib(pathname) {
  return pathname.includes('/lib/') || pathname.includes('/tessdata/') || pathname.includes('/models/');
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  // 대용량 정적 라이브러리(opencv.js, tesseract, tessdata, ML 모델·런타임)는 캐시 우선(오프라인 속도)
  if (isHeavyStaticLib(reqUrl.pathname)) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((resp) => {
          if (resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
          }
          return resp;
        });
      })
    );
    return;
  }

  // 앱 코드(HTML/CSS/JS)는 네트워크 우선 + 오프라인 시 캐시 폴백 (배포 즉시 갱신 보장)
  event.respondWith(
    fetch(event.request)
      .then((resp) => {
        if (resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        }
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
