/* Service Worker: lưu toàn bộ app vào bộ nhớ đệm để chạy offline.
 * Khi sửa file, tăng PHIEN_BAN để iPhone tải bản mới. */
const PHIEN_BAN = 'scan-vb-v5';
const TEP = [
  './', 'index.html', 'app.js', 'style.css', 'manifest.json',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'fonts/DejaVuSans-vi.ttf',
  'lib/jspdf.umd.min.js', 'lib/tesseract.min.js', 'lib/worker.min.js', 'lib/opencv.js',
  'lib/tesseract-core/tesseract-core-lstm.wasm.js',
  'lib/tesseract-core/tesseract-core-simd-lstm.wasm.js',
  'lib/tesseract-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  'lib/lang/vie.traineddata.gz', 'lib/lang/eng.traineddata.gz',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(PHIEN_BAN).then((c) => c.addAll(TEP)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((ds) => Promise.all(ds.filter((k) => k !== PHIEN_BAN).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request)));
});
