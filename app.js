/* Scan văn bản – PWA chạy hoàn toàn trên máy (offline).
 * Thư viện: OpenCV.js (dò viền, nắn phẳng, lọc ảnh), Tesseract.js (OCR vie+eng), jsPDF (xuất PDF).
 */
'use strict';

const KICH_THUOC_TOI_DA = 2400;   // cạnh dài tối đa của ảnh làm việc (đủ nét cho OCR, nhẹ RAM iPhone)
const CHAT_LUONG_JPEG = 0.85;
const $ = (s) => document.querySelector(s);

/* ---------------- Tiện ích giao diện ---------------- */
function hienMan(id) {
  document.querySelectorAll('.man').forEach((m) => m.classList.toggle('an', m.id !== id));
}
function cho(bat, chu) {
  $('#cho').classList.toggle('an', !bat);
  if (chu) $('#cho-chu').textContent = chu;
}
let _hetBao;
function bao(chu, ms = 2500) {
  const el = $('#thong-bao');
  el.textContent = chu; el.classList.remove('an');
  clearTimeout(_hetBao); _hetBao = setTimeout(() => el.classList.add('an'), ms);
}
const ngu = () => new Promise((r) => setTimeout(r, 30)); // nhường luồng để giao diện kịp vẽ
const taoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
function dinhDangNgay(t) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function canvasSangBlob(cv, kieu = 'image/jpeg', cl = CHAT_LUONG_JPEG) {
  return new Promise((r) => cv.toBlob(r, kieu, cl));
}
function blobSangAnh(blob) {
  return new Promise((ok, loi) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); loi(new Error('Không đọc được ảnh')); };
    img.src = url;
  });
}
// Đọc ảnh và thu nhỏ về KICH_THUOC_TOI_DA (Safari tự xoay theo EXIF)
async function docAnh(blob) {
  const img = await blobSangAnh(blob);
  const tl = Math.min(1, KICH_THUOC_TOI_DA / Math.max(img.naturalWidth, img.naturalHeight));
  const cv = document.createElement('canvas');
  cv.width = Math.round(img.naturalWidth * tl);
  cv.height = Math.round(img.naturalHeight * tl);
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return cv;
}

/* ---------------- IndexedDB: lưu lịch sử tài liệu ---------------- */
const CSDL = {
  _db: null,
  mo() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((ok, loi) => {
      const rq = indexedDB.open('scan-van-ban', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('tai_lieu', { keyPath: 'id' });
      rq.onsuccess = () => { this._db = rq.result; ok(this._db); };
      rq.onerror = () => loi(rq.error);
    });
  },
  async _gd(che, fn) {
    const db = await this.mo();
    return new Promise((ok, loi) => {
      const tx = db.transaction('tai_lieu', che);
      const rq = fn(tx.objectStore('tai_lieu'));
      tx.oncomplete = () => ok(rq && rq.result);
      tx.onerror = () => loi(tx.error);
    });
  },
  tatCa() { return this._gd('readonly', (s) => s.getAll()); },
  luu(tl) { return this._gd('readwrite', (s) => s.put(tl)); },
  xoa(id) { return this._gd('readwrite', (s) => s.delete(id)); },
};

/* ---------------- Nạp OpenCV.js (≈10 MB, nạp nền khi mở app) ---------------- */
let _cvHua = null;
function napOpenCV() {
  if (_cvHua) return _cvHua;
  _cvHua = new Promise((ok, loi) => {
    const s = document.createElement('script');
    s.src = 'lib/opencv.js'; s.async = true;
    s.onerror = () => loi(new Error('Không nạp được OpenCV'));
    s.onload = () => {
      let c = window.cv;
      // Lưu ý: đối tượng Module của Emscripten có hàm then() giả → không được resolve trực tiếp
      // bằng nó (sẽ lặp vô hạn). Bỏ then() rồi chỉ resolve bằng true.
      const xong = (m) => { if (m && typeof m.then === 'function' && !(m instanceof Promise)) delete m.then; window.cv = m; ok(true); };
      if (c instanceof Promise) c.then(xong, loi);
      else if (c && c.Mat) xong(c);
      else c.onRuntimeInitialized = () => xong(c);
    };
    document.head.appendChild(s);
  });
  return _cvHua;
}

/* ---------------- Xử lý ảnh bằng OpenCV ---------------- */
const khoangCach = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Sắp 4 điểm theo thứ tự: trên-trái, trên-phải, dưới-phải, dưới-trái
function sapGoc(ds) {
  const tong = ds.map((p) => p.x + p.y), hieu = ds.map((p) => p.y - p.x);
  const tl = ds[tong.indexOf(Math.min(...tong))], br = ds[tong.indexOf(Math.max(...tong))];
  const tr = ds[hieu.indexOf(Math.min(...hieu))], bl = ds[hieu.indexOf(Math.max(...hieu))];
  return [tl, tr, br, bl];
}
function gocCaAnh(w, h) {
  return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
}

// Tự dò viền tờ giấy: thử nhiều cách tách giấy khỏi nền, chấm điểm từng tứ giác tìm được
// rồi chọn tứ giác tốt nhất. Trả về 4 góc (toạ độ ảnh gốc) hoặc null.
function doVien(canvas, canh = 500) {
  const cv = window.cv;
  const tl = canh / Math.max(canvas.width, canvas.height);
  const src = cv.imread(canvas), nho = new cv.Mat();
  cv.resize(src, nho, new cv.Size(0, 0), tl, tl, cv.INTER_AREA);
  src.delete();
  const W = nho.cols, H = nho.rows, dtAnh = W * H;
  const rac = [nho];                       // các Mat cần giải phóng
  const moi = () => { const m = new cv.Mat(); rac.push(m); return m; };
  const k3 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)); rac.push(k3);
  const k9 = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)); rac.push(k9);
  let tot = null, diemTot = 0;

  // Bản đồ biên chung (để kiểm tra 4 cạnh tứ giác có nằm trên mép thật hay không)
  let banDoBien = null;
  function doBamBien(q) {
    let co = 0, tong = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      for (let t = 0.03; t < 0.97; t += 0.02) {
        const x = Math.round(a.x + (b.x - a.x) * t), y = Math.round(a.y + (b.y - a.y) * t);
        tong++;
        if (x <= 2 || y <= 2 || x >= W - 3 || y >= H - 3) { co += 0.5; continue; } // giấy bị khung ảnh cắt
        if (banDoBien.ucharPtr(y, x)[0]) co++;
      }
    }
    return co / tong;
  }
  // Độ nhất quán hai bên mép: bên trong giấy luôn sáng hơn (hoặc luôn tối hơn) bên ngoài.
  // Loại các tứ giác "ăn theo" hoa văn nền (ô vuông khăn bàn, vân gỗ) – hai bên lúc sáng lúc tối.
  let anhXam = null;
  function nhatQuan(q) {
    const tam = { x: q.reduce((s, p) => s + p.x, 0) / 4, y: q.reduce((s, p) => s + p.y, 0) / 4 };
    let sang = 0, toi = 0, tong = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4];
      let nx = -(b.y - a.y), ny = b.x - a.x; const d = Math.hypot(nx, ny) || 1; nx /= d; ny /= d;
      if ((tam.x - a.x) * nx + (tam.y - a.y) * ny < 0) { nx = -nx; ny = -ny; } // pháp tuyến hướng vào trong
      for (let t = 0.05; t < 0.95; t += 0.03) {
        const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
        const xi = Math.round(x + nx * 5), yi = Math.round(y + ny * 5), xo = Math.round(x - nx * 5), yo = Math.round(y - ny * 5);
        if (xo < 0 || yo < 0 || xo >= W || yo >= H || xi < 0 || yi < 0 || xi >= W || yi >= H) continue;
        const ch = anhXam.ucharPtr(yi, xi)[0] - anhXam.ucharPtr(yo, xo)[0];
        tong++; if (ch > 6) sang++; else if (ch < -6) toi++;
      }
    }
    return tong < 10 ? 0.7 : Math.max(sang, toi) / tong;
  }
  // Chấm điểm một tứ giác: nằm trên mép thật, to, gần chữ nhật (góc 50°–130°)
  function chamDiem(pts, dtVung) {
    const q = sapGoc(pts);
    if (new Set(q.map((p) => p.x + ',' + p.y)).size < 4) return;
    const dt = Math.abs(q.reduce((s, p, i) => { const n = q[(i + 1) % 4]; return s + p.x * n.y - n.x * p.y; }, 0)) / 2;
    const tiLe = dt / dtAnh;
    if (tiLe < 0.12 || tiLe > 0.985) return;
    for (let i = 0; i < 4; i++) {
      const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
      const v1 = { x: a.x - b.x, y: a.y - b.y }, v2 = { x: c.x - b.x, y: c.y - b.y };
      const goc = Math.acos((v1.x * v2.x + v1.y * v2.y) / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y) + 1e-9)) * 180 / Math.PI;
      if (goc < 50 || goc > 130) return;
    }
    const bam = doBamBien(q);
    if (bam < 0.6) return;
    const nq = nhatQuan(q);
    if (nq < 0.6) return;
    const dac = Math.min(1, dtVung / dt);
    const diem = Math.pow(bam, 3) * Math.pow(nq, 2) * Math.sqrt(tiLe) * (0.5 + 0.5 * dac);
    if (diem > diemTot) { diemTot = diem; tot = q; }
  }
  // Tìm các đường bao lớn trong ảnh nhị phân, xấp xỉ thành tứ giác
  function timTuGiac(nhiPhan, cheDo) {
    const ct = new cv.MatVector(), hi = new cv.Mat();
    cv.findContours(nhiPhan, ct, hi, cheDo, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < ct.size(); i++) {
      const c = ct.get(i), dt = cv.contourArea(c);
      if (dt > dtAnh * 0.1) {
        const bao = new cv.Mat(); cv.convexHull(c, bao, false, true);
        const chuVi = cv.arcLength(bao, true);
        let coTuGiac = false;
        for (const e of [0.015, 0.025, 0.04, 0.06]) {
          const xap = new cv.Mat(); cv.approxPolyDP(bao, xap, e * chuVi, true);
          if (xap.rows === 4) {
            const p = []; for (let j = 0; j < 4; j++) p.push({ x: xap.data32S[j * 2], y: xap.data32S[j * 2 + 1] });
            chamDiem(p, dt); coTuGiac = true;
          }
          xap.delete(); if (coTuGiac) break;
        }
        if (!coTuGiac) { // dự phòng: hình chữ nhật xoay nhỏ nhất bao quanh
          const r = cv.minAreaRect(bao);
          chamDiem(cv.RotatedRect.points(r).map((p) => ({ x: p.x, y: p.y })), dt * 0.85);
        }
        bao.delete();
      }
      c.delete();
    }
    ct.delete(); hi.delete();
  }

  function timTuHough() {
    const ls = new cv.Mat();
    cv.HoughLinesP(banDoBien, ls, 1, Math.PI / 180, 50, Math.min(W, H) * 0.2, 20);
    const ds = [];
    for (let i = 0; i < ls.rows; i++) {
      const [x1, y1, x2, y2] = ls.data32S.slice(i * 4, i * 4 + 4);
      const goc = ((Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI) + 180) % 180;
      const nx = -(y2 - y1), ny = x2 - x1, d = Math.hypot(nx, ny);
      ds.push({ x1, y1, x2, y2, goc, dai: d, r: (nx * x1 + ny * y1) / d });
    }
    ls.delete();
    ds.sort((a, b) => b.dai - a.dai);
    // Gộp các đoạn gần trùng nhau, chia 2 nhóm: gần ngang và gần dọc
    const ngang = [], doc = [];
    for (const l of ds) {
      const nhom = (l.goc < 45 || l.goc > 135) ? ngang : doc;
      if (nhom.length >= 14) continue;
      if (nhom.some((m) => Math.abs(m.r - l.r) < 10 && Math.min(Math.abs(m.goc - l.goc), 180 - Math.abs(m.goc - l.goc)) < 8)) continue;
      nhom.push(l);
    }
    const giao = (a, b) => {
      const d = (a.x1 - a.x2) * (b.y1 - b.y2) - (a.y1 - a.y2) * (b.x1 - b.x2);
      if (Math.abs(d) < 1e-6) return null;
      const u = a.x1 * a.y2 - a.y1 * a.x2, v = b.x1 * b.y2 - b.y1 * b.x2;
      const p = { x: (u * (b.x1 - b.x2) - (a.x1 - a.x2) * v) / d, y: (u * (b.y1 - b.y2) - (a.y1 - a.y2) * v) / d };
      return (p.x < -W * 0.05 || p.y < -H * 0.05 || p.x > W * 1.05 || p.y > H * 1.05) ? null : p;
    };
    for (let i = 0; i < ngang.length; i++) for (let j = i + 1; j < ngang.length; j++)
      for (let m = 0; m < doc.length; m++) for (let n = m + 1; n < doc.length; n++) {
        const p = [giao(ngang[i], doc[m]), giao(ngang[i], doc[n]), giao(ngang[j], doc[n]), giao(ngang[j], doc[m])];
        if (p.every(Boolean)) chamDiem(p.map((q) => ({ x: Math.max(0, Math.min(W - 1, q.x)), y: Math.max(0, Math.min(H - 1, q.y)) })), 0);
      }
  }

  try {
    // Các kênh ảnh: độ sáng (giấy trắng) và độ bão hoà màu (giấy ít màu, nền có màu)
    const xam = moi(); cv.cvtColor(nho, xam, cv.COLOR_RGBA2GRAY);
    const rgb = moi(); cv.cvtColor(nho, rgb, cv.COLOR_RGBA2RGB);
    const hsv = moi(); cv.cvtColor(rgb, hsv, cv.COLOR_RGB2HSV);
    const kenh = new cv.MatVector(); cv.split(hsv, kenh);
    const bh = moi(); kenh.get(1).copyTo(bh); kenh.delete();
    // Bản đồ biên chung = Canny trên ảnh xám ∪ Canny trên độ bão hoà (đã xoá chữ)
    anhXam = moi(); cv.morphologyEx(xam, anhXam, cv.MORPH_CLOSE, k9); cv.GaussianBlur(anhXam, anhXam, new cv.Size(5, 5), 0);
    banDoBien = moi();
    {
      const t1 = moi(), t2 = moi(), t3 = moi();
      cv.morphologyEx(xam, t1, cv.MORPH_CLOSE, k9); cv.GaussianBlur(t1, t1, new cv.Size(5, 5), 0);
      cv.Canny(t1, t2, 12, 40);
      cv.morphologyEx(bh, t1, cv.MORPH_CLOSE, k9); cv.GaussianBlur(t1, t1, new cv.Size(5, 5), 0);
      cv.Canny(t1, t3, 12, 40);
      cv.bitwise_or(t2, t3, banDoBien);
      cv.dilate(banDoBien, banDoBien, k3, new cv.Point(-1, -1), 2);
    }
    for (const goc of [xam, bh]) {
      const mo = moi(); cv.GaussianBlur(goc, mo, new cv.Size(5, 5), 0);
      // Xoá chữ trong giấy để chỉ còn mép giấy
      const dong = moi(); cv.morphologyEx(mo, dong, cv.MORPH_CLOSE, k9);
      // Cách 1: biên Canny với ngưỡng tự động theo trung vị độ sáng
      const tb = cv.mean(dong)[0];
      for (const [a, b] of [[0.4 * tb, 1.0 * tb], [8, 25], [15, 50], [40, 120]]) {
        const bien = moi(); cv.Canny(dong, bien, a, b);
        cv.dilate(bien, bien, k3, new cv.Point(-1, -1), 2);
        // Vẽ khung viền ảnh để mép giấy chạm khung vẫn khép kín
        cv.rectangle(bien, new cv.Point(0, 0), new cv.Point(W - 1, H - 1), new cv.Scalar(255), 2);
        timTuGiac(bien, cv.RETR_LIST);
      }
      // Cách 2: tách ngưỡng Otsu (giấy sáng/nền tối và ngược lại)
      for (const dao of [false, true]) {
        const np = moi();
        cv.threshold(dong, np, 0, 255, (dao ? cv.THRESH_BINARY_INV : cv.THRESH_BINARY) + cv.THRESH_OTSU);
        cv.morphologyEx(np, np, cv.MORPH_OPEN, k9);
        timTuGiac(np, cv.RETR_EXTERNAL);
      }
    }
    // Cách 3: ghép tứ giác từ các đoạn thẳng dài (Hough) – dùng khi mép giấy bị bóng/hoa văn cắt đứt
    timTuHough();
  } finally {
    rac.forEach((m) => m.delete());
  }
  if (!tot) return null;
  return tot.map((p) => ({
    x: Math.max(0, Math.min(canvas.width, p.x / tl)), y: Math.max(0, Math.min(canvas.height, p.y / tl)),
  }));
}

// Ước lượng nền giấy (bóng đổ) rồi chia để làm nền trắng đều
function xoaBong(kenh) {
  const cv = window.cv;
  const nho = new cv.Mat(), nen = new cv.Mat(), ra = new cv.Mat();
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  cv.resize(kenh, nho, new cv.Size(0, 0), 0.25, 0.25, cv.INTER_AREA);
  cv.dilate(nho, nho, k);                 // xoá nét chữ, giữ màu nền
  cv.medianBlur(nho, nho, 15);
  cv.resize(nho, nen, new cv.Size(kenh.cols, kenh.rows), 0, 0, cv.INTER_LINEAR);
  cv.divide(kenh, nen, ra, 255);          // ảnh / nền * 255 → nền thành trắng
  cv.normalize(ra, ra, 0, 255, cv.NORM_MINMAX);
  [nho, nen, k].forEach((m) => m.delete());
  return ra;
}

// Tự cắt sát mép giấy: bỏ các dải nền tối còn sót ở 4 rìa sau khi nắn phẳng
// (do góc dò lệch vài điểm ảnh hoặc mép giấy hơi cong). Trả về Mat mới.
function catMep(phang) {
  const cv = window.cv;
  const xam = new cv.Mat(); cv.cvtColor(phang, xam, cv.COLOR_RGBA2GRAY);
  const W = xam.cols, H = xam.rows, d = xam.data;
  // Độ sáng của giấy: lấy phân vị 80% vùng giữa ảnh
  const mau = [];
  for (let y = Math.floor(H * 0.25); y < H * 0.75; y += 7) for (let x = Math.floor(W * 0.25); x < W * 0.75; x += 7) mau.push(d[y * W + x]);
  mau.sort((a, b) => a - b);
  const giay = mau[Math.floor(mau.length * 0.8)] || 255;
  const nguong = giay * 0.72;              // điểm ảnh tối hơn mức này coi là "nền/tối"
  // Tỉ lệ điểm tối trên một hàng / một cột
  const tiHang = (y) => { let n = 0; for (let x = 0; x < W; x += 2) if (d[y * W + x] < nguong) n++; return n / Math.ceil(W / 2); };
  const tiCot = (x) => { let n = 0; for (let y = 0; y < H; y += 2) if (d[y * W + x] < nguong) n++; return n / Math.ceil(H / 2); };
  // Đi từ rìa vào trong: còn gặp dải tối (cho phép khe sáng ngắn) thì cắt tiếp, tối đa 8%
  function quet(n, ti, nguoc) {
    const gioiHan = Math.floor(n * 0.08), khe = Math.max(3, Math.floor(n * 0.006));
    let cat = 0, sang = 0;
    for (let i = 0; i < gioiHan; i++) {
      const v = ti(nguoc ? n - 1 - i : i);
      if (v > 0.5) { cat = i + 1; sang = 0; } else if (++sang > khe) break;
    }
    return cat ? cat + Math.max(2, Math.floor(n * 0.003)) : 0; // cắt thêm chút cho sạch
  }
  const tren = quet(H, tiHang, false), duoi = quet(H, tiHang, true);
  const trai = quet(W, tiCot, false), phai = quet(W, tiCot, true);
  xam.delete();
  const rw = W - trai - phai, rh = H - tren - duoi;
  if (rw < W * 0.8 || rh < H * 0.8) return phang.clone(); // cắt quá nhiều → bỏ qua cho an toàn
  return phang.roi(new cv.Rect(trai, tren, rw, rh)).clone();
}

// Tìm các mảng tối dính vào rìa ảnh (nền sót lại, mép giấy cong, bóng) trong dải 7% quanh viền.
// Trả về mặt nạ Uint8Array (1 = cần tô trắng). Chữ không chạm rìa nên không bị ảnh hưởng.
function matNaMep(phang) {
  const cv = window.cv;
  const xam = new cv.Mat(); cv.cvtColor(phang, xam, cv.COLOR_RGBA2GRAY);
  const W = xam.cols, H = xam.rows, d = xam.data;
  const mau = [];
  for (let y = Math.floor(H * 0.25); y < H * 0.75; y += 7) for (let x = Math.floor(W * 0.25); x < W * 0.75; x += 7) mau.push(d[y * W + x]);
  mau.sort((a, b) => a - b);
  const nguong = (mau[Math.floor(mau.length * 0.8)] || 255) * 0.72;
  const bx = Math.ceil(W * 0.07), by = Math.ceil(H * 0.07);
  const trongDai = (x, y) => x < bx || y < by || x >= W - bx || y >= H - by;
  const mn = new Uint8Array(W * H), hang = new Int32Array(W * H), px = phang.data;
  // Mực màu rõ (dấu đỏ giáp lai, chữ ký mực xanh) thì giữ lại, không coi là nền
  const laMuc = (i) => { const r = px[i * 4], g = px[i * 4 + 1], b = px[i * 4 + 2];
    return r - Math.max(g, b) > 50 || b - Math.max(r, g) > 40; };
  let dau = 0, cuoi = 0;
  const them = (x, y) => { const i = y * W + x; if (!mn[i] && d[i] < nguong && !laMuc(i)) { mn[i] = 1; hang[cuoi++] = i; } };
  for (let x = 0; x < W; x++) { them(x, 0); them(x, H - 1); }
  for (let y = 0; y < H; y++) { them(0, y); them(W - 1, y); }
  while (dau < cuoi) { // loang (BFS) trong dải viền
    const i = hang[dau++], x = i % W, y = (i - x) / W;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx >= 0 && ny >= 0 && nx < W && ny < H && trongDai(nx, ny)) them(nx, ny);
    }
  }
  xam.delete();
  return cuoi ? mn : null;
}

// Nắn phẳng theo 4 góc + xoay + áp bộ lọc. Trả về canvas kết quả.
function xuLyTrang(canvas, goc, xoay, loc, catTuDong = true) {
  // catTuDong: tự cắt dải nền ở rìa + tô trắng mảng tối dính mép
  const cv = window.cv;
  const [tl, tr, br, bl] = goc;
  let w = Math.round(Math.max(khoangCach(tl, tr), khoangCach(bl, br)));
  let h = Math.round(Math.max(khoangCach(tl, bl), khoangCach(tr, br)));
  const tlMax = Math.min(1, KICH_THUOC_TOI_DA / Math.max(w, h));
  w = Math.max(10, Math.round(w * tlMax)); h = Math.max(10, Math.round(h * tlMax));
  const src = cv.imread(canvas); let phang = new cv.Mat();
  const mSrc = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
  const mDst = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(mSrc, mDst);
  cv.warpPerspective(src, phang, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  [src, mSrc, mDst, M].forEach((m) => m.delete());
  if (catTuDong) { const c = catMep(phang); phang.delete(); phang = c; }

  // Xoay theo bội số 90°
  const buoc = ((xoay % 360) + 360) % 360 / 90;
  if (buoc) {
    const ma = [null, cv.ROTATE_90_CLOCKWISE, cv.ROTATE_180, cv.ROTATE_90_COUNTERCLOCKWISE][buoc];
    cv.rotate(phang, phang, ma);
  }

  const matNa = catTuDong && loc !== 'goc' ? matNaMep(phang) : null;
  let ra = phang;
  if (loc === 'mau') {
    const rgb = new cv.Mat(); cv.cvtColor(phang, rgb, cv.COLOR_RGBA2RGB);
    const kenh = new cv.MatVector(); cv.split(rgb, kenh);
    const kenhMoi = new cv.MatVector();
    const tam = [];
    for (let i = 0; i < 3; i++) { const c = kenh.get(i); const x = xoaBong(c); tam.push(c, x); kenhMoi.push_back(x); }
    ra = new cv.Mat(); cv.merge(kenhMoi, ra);
    tam.forEach((m) => m.delete()); [rgb, kenh, kenhMoi, phang].forEach((m) => m.delete());
  } else if (loc === 'xam' || loc === 'td') {
    const xam = new cv.Mat(); cv.cvtColor(phang, xam, cv.COLOR_RGBA2GRAY);
    ra = xoaBong(xam); xam.delete(); phang.delete();
    if (loc === 'td') {
      // Ngưỡng thích nghi: chữ đen rõ, nền trắng, ít ảnh hưởng bởi ánh sáng không đều
      cv.adaptiveThreshold(ra, ra, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 15);
    }
  }
  if (matNa) { // tô trắng các mảng tối dính rìa
    const kc = ra.channels(), dl = ra.data;
    for (let i = 0; i < matNa.length; i++) if (matNa[i]) for (let c = 0; c < kc; c++) dl[i * kc + c] = 255;
  }
  if (catTuDong && loc !== 'goc') {
    // Tô trắng một viền mỏng (0,6%) để rìa bản scan sạch hẳn
    const m = Math.max(4, Math.round(Math.min(ra.cols, ra.rows) * 0.006));
    const trang = ra.channels() === 1 ? new cv.Scalar(255) : new cv.Scalar(255, 255, 255, 255);
    cv.rectangle(ra, new cv.Point(0, 0), new cv.Point(ra.cols - 1, ra.rows - 1), trang, m * 2);
  }
  const out = document.createElement('canvas');
  cv.imshow(out, ra);
  ra.delete();
  return out;
}

/* ---------------- Màn hình cắt viền ---------------- */
const Cat = {
  hang: [],          // hàng đợi ảnh cần chỉnh: {canvas, blob, goc, xoay, loc, trangId?}
  dang: null,        // mục đang chỉnh
  tl: 1,             // tỉ lệ hiển thị so với ảnh
  keo: -1,
  ketThuc: null,     // hàm gọi khi xong hết hàng đợi
  cv: $('#cv-cat'),

  batDau(ds, ketThuc) {
    this.hang = ds; this.ketThuc = ketThuc;
    hienMan('man-cat');
    this.tiep();
  },
  tiep() {
    this.dang = this.hang.shift() || null;
    if (!this.dang) { const f = this.ketThuc; this.ketThuc = null; f && f(); return; }
    $('#cat-tieu-de').textContent = this.hang.length ? `Chỉnh trang (còn ${this.hang.length})` : 'Chỉnh trang';
    $('#cv-xem').classList.add('an'); this.cv.classList.remove('an');
    $('#cat-xem').textContent = '👁 Xem kết quả';
    this.capNhatLoc();
    requestAnimationFrame(() => this.ve());
  },
  capNhatLoc() {
    document.querySelectorAll('#cat-loc [data-loc]').forEach((b) => b.classList.toggle('chon', b.dataset.loc === this.dang.loc));
    $('#cat-sach').checked = this.dang.sachMep !== false;
  },
  ve() {
    const d = this.dang; if (!d) return;
    const vung = this.cv.parentElement;
    const W = vung.clientWidth - 16, H = vung.clientHeight - 16;
    this.tl = Math.min(W / d.canvas.width, H / d.canvas.height);
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(d.canvas.width * this.tl), ch = Math.round(d.canvas.height * this.tl);
    this.cv.width = cw * dpr; this.cv.height = ch * dpr;
    this.cv.style.width = cw + 'px'; this.cv.style.height = ch + 'px';
    const g = this.cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.drawImage(d.canvas, 0, 0, cw, ch);
    const p = d.goc.map((q) => ({ x: q.x * this.tl, y: q.y * this.tl }));
    // Làm tối phần ngoài vùng chọn
    g.fillStyle = 'rgba(0,0,0,.45)';
    g.beginPath(); g.rect(0, 0, cw, ch);
    g.moveTo(p[0].x, p[0].y); p.slice(1).reverse().forEach((q) => g.lineTo(q.x, q.y)); g.closePath();
    g.fill('evenodd');
    g.strokeStyle = '#2ecc71'; g.lineWidth = 2;
    g.beginPath(); p.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y))); g.closePath(); g.stroke();
    p.forEach((q, i) => {
      g.beginPath(); g.arc(q.x, q.y, i === this.keo ? 16 : 12, 0, Math.PI * 2);
      g.fillStyle = 'rgba(46,204,113,.35)'; g.fill(); g.lineWidth = 3; g.stroke();
    });
  },
  viTri(e) {
    const r = this.cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) / this.tl, y: (e.clientY - r.top) / this.tl };
  },
  ganSuKien() {
    this.cv.addEventListener('pointerdown', (e) => {
      if (!this.dang) return;
      const p = this.viTri(e);
      let gan = -1, min = 40 / this.tl; // bán kính chạm 40px màn hình
      this.dang.goc.forEach((q, i) => { const k = khoangCach(p, q); if (k < min) { min = k; gan = i; } });
      this.keo = gan;
      if (gan >= 0) { this.cv.setPointerCapture(e.pointerId); this.ve(); }
    });
    this.cv.addEventListener('pointermove', (e) => {
      if (this.keo < 0) return;
      const p = this.viTri(e), c = this.dang.canvas;
      this.dang.goc[this.keo] = { x: Math.max(0, Math.min(c.width, p.x)), y: Math.max(0, Math.min(c.height, p.y)) };
      this.ve();
    });
    const tha = () => { if (this.keo >= 0) { this.keo = -1; this.ve(); } };
    this.cv.addEventListener('pointerup', tha);
    this.cv.addEventListener('pointercancel', tha);
    window.addEventListener('resize', () => this.dang && this.ve());

    $('#cat-tu-dong').onclick = async () => {
      cho(true, 'Đang dò viền…'); await napOpenCV(); await ngu();
      const g = doVien(this.dang.canvas); cho(false);
      if (g) { this.dang.goc = g; this.ve(); } else bao('Không tìm thấy viền giấy, hãy kéo góc bằng tay');
    };
    $('#cat-ca-anh').onclick = () => { this.dang.goc = gocCaAnh(this.dang.canvas.width, this.dang.canvas.height); this.ve(); };
    $('#cat-xoay').onclick = () => { this.dang.xoay = (this.dang.xoay + 90) % 360; bao(`Trang sẽ xoay ${this.dang.xoay}°`); if (!$('#cv-xem').classList.contains('an')) this.xemThu(); };
    document.querySelectorAll('#cat-loc [data-loc]').forEach((b) => (b.onclick = () => {
      this.dang.loc = b.dataset.loc; this.capNhatLoc();
      if (!$('#cv-xem').classList.contains('an')) this.xemThu();
    }));
    $('#cat-sach').onchange = () => {
      this.dang.sachMep = $('#cat-sach').checked;
      if (!$('#cv-xem').classList.contains('an')) this.xemThu();
    };
    $('#cat-xem').onclick = () => {
      if ($('#cv-xem').classList.contains('an')) this.xemThu();
      else { $('#cv-xem').classList.add('an'); this.cv.classList.remove('an'); $('#cat-xem').textContent = '👁 Xem kết quả'; this.ve(); }
    };
    $('#cat-huy').onclick = () => { this.hang = []; this.dang = null; const f = this.ketThuc; this.ketThuc = null; f && f(true); };
    $('#cat-xong').onclick = () => this.luu();
  },
  async xemThu() {
    cho(true, 'Đang xử lý ảnh…'); await napOpenCV(); await ngu();
    try {
      const out = xuLyTrang(this.dang.canvas, this.dang.goc, this.dang.xoay, this.dang.loc, this.dang.sachMep !== false);
      const xem = $('#cv-xem'), vung = xem.parentElement;
      const t = Math.min((vung.clientWidth - 16) / out.width, (vung.clientHeight - 16) / out.height);
      xem.width = out.width; xem.height = out.height;
      xem.getContext('2d').drawImage(out, 0, 0);
      xem.style.width = Math.round(out.width * t) + 'px'; xem.style.height = Math.round(out.height * t) + 'px';
      xem.classList.remove('an'); this.cv.classList.add('an');
      $('#cat-xem').textContent = '✎ Sửa góc';
    } finally { cho(false); }
  },
  async luu() {
    const d = this.dang;
    cho(true, 'Đang lưu trang…'); await napOpenCV(); await ngu();
    try {
      const out = xuLyTrang(d.canvas, d.goc, d.xoay, d.loc, d.sachMep !== false);
      const anhRa = await canvasSangBlob(out);
      const trang = {
        id: d.trangId || taoId(), goc_anh: d.blob, goc: d.goc, xoay: d.xoay, loc: d.loc,
        sachMep: d.sachMep !== false, anh: anhRa, rong: out.width, cao: out.height, chu: '', dong: null,
      };
      await TaiLieu.datTrang(trang);
    } catch (e) { console.error(e); bao('Lỗi xử lý ảnh: ' + e.message); }
    cho(false);
    this.tiep();
  },
};

/* ---------------- Tài liệu hiện tại ---------------- */
const TaiLieu = {
  hien: null,
  _url: [],
  moi() {
    const now = Date.now();
    return { id: taoId(), ten: 'Tài liệu ' + dinhDangNgay(now), tao: now, sua: now, trang: [] };
  },
  async datTrang(tr) {
    if (!this.hien) this.hien = this.moi();
    const i = this.hien.trang.findIndex((t) => t.id === tr.id);
    if (i >= 0) this.hien.trang[i] = tr; else this.hien.trang.push(tr);
    await this.luu();
  },
  async luu() {
    this.hien.sua = Date.now();
    this.hien.chu = this.hien.trang.map((t) => t.chu).join('\n\n');
    await CSDL.luu(this.hien);
  },
  mo(tl) { this.hien = tl; hienMan('man-tl'); this.ve(); },
  ve() {
    const tl = this.hien;
    this._url.forEach((u) => URL.revokeObjectURL(u)); this._url = [];
    $('#tl-ten').value = tl.ten;
    const luoi = $('#tl-trang'); luoi.innerHTML = '';
    tl.trang.forEach((t, i) => {
      const url = URL.createObjectURL(t.anh); this._url.push(url);
      const el = document.createElement('div'); el.className = 'trang';
      el.innerHTML = `<img src="${url}" alt="Trang ${i + 1}">
        <div class="so"><b>Trang ${i + 1}</b>${t.dong ? '<span class="ocr-ok">✓ đã OCR</span>' : ''}</div>
        <div class="nut-trang"><button data-l="sua" title="Chỉnh">✎</button><button data-l="len" title="Lên">↑</button>
        <button data-l="xuong" title="Xuống">↓</button><button data-l="xoa" title="Xoá">🗑</button></div>`;
      el.querySelectorAll('button').forEach((b) => (b.onclick = () => this.thaoTac(b.dataset.l, i)));
      luoi.appendChild(el);
    });
    $('#tl-chu').value = this.vanBan();
  },
  vanBan() {
    const tr = this.hien.trang;
    if (!tr.some((t) => t.chu)) return '';
    return tr.map((t, i) => (tr.length > 1 ? `--- Trang ${i + 1} ---\n` : '') + (t.chu || '')).join('\n\n');
  },
  async thaoTac(loai, i) {
    const tr = this.hien.trang;
    if (loai === 'len' && i > 0) [tr[i - 1], tr[i]] = [tr[i], tr[i - 1]];
    else if (loai === 'xuong' && i < tr.length - 1) [tr[i + 1], tr[i]] = [tr[i], tr[i + 1]];
    else if (loai === 'xoa') {
      if (!confirm(`Xoá trang ${i + 1}? Không khôi phục được.`)) return;
      tr.splice(i, 1);
    } else if (loai === 'sua') {
      const t = tr[i];
      const canvas = await docAnh(t.goc_anh);
      Cat.batDau([{ canvas, blob: t.goc_anh, goc: t.goc, xoay: t.xoay, loc: t.loc, sachMep: t.sachMep !== false, trangId: t.id }], () => this.mo(this.hien));
      return;
    } else return;
    await this.luu(); this.ve();
  },
};

/* ---------------- Lấy ảnh từ camera / thư viện ---------------- */
let nguonTL = false; // true: đang thêm trang vào tài liệu đang mở; false: tạo tài liệu mới

// Đưa danh sách ảnh sang màn hình chỉnh góc, xong thì mở tài liệu
function moCat(ds) {
  if (!nguonTL) TaiLieu.hien = null; // từ màn danh sách → tạo tài liệu mới
  Cat.batDau(ds, () => {
    if (TaiLieu.hien && TaiLieu.hien.trang.length) TaiLieu.mo(TaiLieu.hien);
    else { hienMan('man-ds'); veDanhSach(); }
  });
}

async function nhanFile(files) {
  const ds = [];
  let khongThayVien = 0;
  cho(true, 'Đang đọc ảnh…');
  try {
    await napOpenCV();
    for (const f of files) {
      const canvas = await docAnh(f);
      await ngu();
      const thay = doVien(canvas, 800);
      if (!thay) khongThayVien++;
      const goc = thay || gocCaAnh(canvas.width, canvas.height);
      // Lưu bản thu nhỏ của ảnh gốc để có thể chỉnh lại góc về sau
      const blob = await canvasSangBlob(canvas, 'image/jpeg', 0.9);
      ds.push({ canvas, blob, goc, xoay: 0, loc: 'mau' });
    }
  } catch (e) { console.error(e); bao('Không đọc được ảnh: ' + e.message); }
  cho(false);
  Camera.dung();
  if (!ds.length) { if (!$('#man-camera').classList.contains('an')) Camera.dong(); return; }
  if (khongThayVien) bao(`Không tự dò được viền ở ${khongThayVien} ảnh – hãy kéo 4 góc xanh bằng tay`, 4000);
  moCat(ds);
}

/* ---------------- Camera trực tiếp: khung viền bám mép giấy, tự chụp ---------------- */
const Camera = {
  luong: null,        // MediaStream đang mở
  chay: false,        // vòng lặp dò viền đang chạy
  anh: [],            // các trang đã chụp trong lượt này
  goc: null,          // 4 góc đang hiển thị (toạ độ khung hình video)
  truoc: null,        // 4 góc lần dò trước (để đo độ ổn định)
  onDinh: 0,          // số lần dò liên tiếp mà khung gần như đứng yên
  mat: 0,             // số lần dò liên tiếp không thấy giấy
  lanChup: 0,         // thời điểm chụp gần nhất
  nho: document.createElement('canvas'),
  video: $('#cam-video'),
  phu: $('#cam-phu'),

  hoTro() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.isSecureContext);
  },
  async mo() {
    this.anh = []; this.goc = null; this.truoc = null; this.onDinh = 0; this.mat = 0;
    this.capNhatNut();
    hienMan('man-camera');
    this.goiY('Đang mở camera…');
    try {
      await this.batLuong();
      await napOpenCV();
      this.goiY('Đưa tờ giấy vào khung hình');
      this.chay = true; this.vongLap();
    } catch (e) {
      console.error(e);
      this.goiY('Không mở được camera. Hãy cho phép quyền camera, hoặc bấm “App Camera”.');
    }
  },
  async batLuong() {
    if (this.luong && this.luong.getVideoTracks().some((t) => t.readyState === 'live')) return;
    this.luong = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
    this.video.srcObject = this.luong;
    await this.video.play();
  },
  // Tắt camera (giữ nguyên màn hình)
  dung() {
    this.chay = false;
    if (this.luong) { this.luong.getTracks().forEach((t) => t.stop()); this.luong = null; }
    this.video.srcObject = null;
  },
  // Đóng màn hình camera, quay về màn trước
  dong() {
    this.dung();
    if (nguonTL && TaiLieu.hien) TaiLieu.mo(TaiLieu.hien); else { hienMan('man-ds'); veDanhSach(); }
  },
  giuGoiY: 0,
  goiY(chu) { if (Date.now() > this.giuGoiY) $('#cam-goi-y').textContent = chu; },
  capNhatNut() {
    $('#cam-xong').textContent = `Xong (${this.anh.length})`;
    $('#cam-xong').disabled = !this.anh.length;
  },
  // Vị trí khung video thật trong phần tử <video> (object-fit: contain)
  khungVideo() {
    const v = this.video, ew = v.clientWidth, eh = v.clientHeight;
    const k = Math.min(ew / v.videoWidth, eh / v.videoHeight);
    return { k, x: (ew - v.videoWidth * k) / 2, y: (eh - v.videoHeight * k) / 2, ew, eh };
  },
  vongLap() {
    if (!this.chay) return;
    const v = this.video;
    if (v.readyState >= 2 && v.videoWidth) {
      // Thu nhỏ khung hình xuống ~360px rồi dò viền cho nhanh
      const tl = 360 / Math.max(v.videoWidth, v.videoHeight);
      this.nho.width = Math.round(v.videoWidth * tl); this.nho.height = Math.round(v.videoHeight * tl);
      this.nho.getContext('2d', { willReadFrequently: true }).drawImage(v, 0, 0, this.nho.width, this.nho.height);
      let g = null;
      try { g = doVien(this.nho, 360); } catch (e) { console.warn(e); }
      if (g) {
        g = g.map((p) => ({ x: p.x / tl, y: p.y / tl }));
        this.mat = 0;
        // Làm mượt để khung không giật
        this.goc = this.goc ? this.goc.map((p, i) => ({ x: p.x * 0.4 + g[i].x * 0.6, y: p.y * 0.4 + g[i].y * 0.6 })) : g;
        const dich = this.truoc ? Math.max(...g.map((p, i) => khoangCach(p, this.truoc[i]))) : 1e9;
        this.onDinh = dich < Math.max(v.videoWidth, v.videoHeight) * 0.02 ? this.onDinh + 1 : 0;
        this.truoc = g;
      } else if (++this.mat > 3) { this.goc = null; this.truoc = null; this.onDinh = 0; }
      this.ve();
      const tuChup = $('#cam-tu-chup').checked;
      if (this.goc && tuChup && this.onDinh >= 6 && Date.now() - this.lanChup > 2500) { this.chup(); }
      else if (this.goc) this.goiY(tuChup ? (this.onDinh >= 2 ? 'Giữ yên… sắp tự chụp' : 'Đã thấy giấy – giữ yên máy') : 'Đã thấy giấy – bấm nút chụp');
      else this.goiY('Đưa tờ giấy vào khung hình (nền tối giúp dò tốt hơn)');
    }
    setTimeout(() => requestAnimationFrame(() => this.vongLap()), 60);
  },
  ve() {
    const c = this.phu, kv = this.khungVideo(), dpr = window.devicePixelRatio || 1;
    c.width = kv.ew * dpr; c.height = kv.eh * dpr;
    c.style.width = kv.ew + 'px'; c.style.height = kv.eh + 'px';
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, kv.ew, kv.eh);
    if (!this.goc) return;
    const p = this.goc.map((q) => ({ x: kv.x + q.x * kv.k, y: kv.y + q.y * kv.k }));
    const sapChup = $('#cam-tu-chup').checked && this.onDinh >= 2;
    g.beginPath(); p.forEach((q, i) => (i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y))); g.closePath();
    g.fillStyle = sapChup ? 'rgba(46,204,113,.35)' : 'rgba(46,204,113,.18)'; g.fill();
    g.lineWidth = 3; g.strokeStyle = '#2ecc71'; g.stroke();
    p.forEach((q) => { g.beginPath(); g.arc(q.x, q.y, 7, 0, Math.PI * 2); g.fillStyle = '#2ecc71'; g.fill(); });
  },
  // Chụp khung hình hiện tại với độ phân giải đầy đủ của camera
  async chup() {
    const v = this.video; if (!v.videoWidth) return;
    this.lanChup = Date.now(); this.onDinh = 0;
    const tl = Math.min(1, KICH_THUOC_TOI_DA / Math.max(v.videoWidth, v.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.videoWidth * tl); canvas.height = Math.round(v.videoHeight * tl);
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    let goc = this.goc ? this.goc.map((p) => ({ x: p.x * tl, y: p.y * tl })) : gocCaAnh(canvas.width, canvas.height);
    // Dò lại trên ảnh vừa chụp ở độ phân giải cao hơn để góc khớp sát mép giấy hơn
    try {
      const tinh = doVien(canvas, 800);
      const lech = tinh && this.goc ? Math.max(...tinh.map((p, i) => khoangCach(p, goc[i]))) : 1e9;
      if (tinh && (!this.goc || lech < Math.max(canvas.width, canvas.height) * 0.06)) goc = tinh;
    } catch (e) { console.warn(e); }
    // Hiệu ứng nháy trắng + rung nhẹ (nếu máy hỗ trợ)
    const n = $('#cam-nhay'); n.classList.remove('an'); setTimeout(() => n.classList.add('an'), 120);
    if (navigator.vibrate) navigator.vibrate(30);
    this.anh.push({ canvas, goc });
    this.capNhatNut();
    this.giuGoiY = Date.now() + 1500;
    $('#cam-goi-y').textContent = `✓ Đã chụp trang ${this.anh.length}`;
  },
  async xong() {
    if (!this.anh.length) return;
    this.dung();
    cho(true, 'Đang chuẩn bị trang…');
    const ds = [];
    for (const a of this.anh) {
      ds.push({ canvas: a.canvas, blob: await canvasSangBlob(a.canvas, 'image/jpeg', 0.9), goc: a.goc, xoay: 0, loc: 'mau' });
    }
    this.anh = [];
    cho(false);
    moCat(ds);
  },
  ganSuKien() {
    $('#cam-chup').onclick = () => this.chup();
    $('#cam-xong').onclick = () => this.xong();
    $('#cam-dong').onclick = () => {
      if (this.anh.length && !confirm(`Bỏ ${this.anh.length} trang vừa chụp?`)) return;
      this.anh = []; this.dong();
    };
    // Dự phòng: dùng app Camera của iPhone (ảnh nét hơn, nhưng không có khung dò trực tiếp)
    $('#cam-app').onclick = () => { this.dung(); const o = $('#o-chup'); o.value = ''; o.click(); };
    // iOS tắt camera khi app chạy nền → bật lại khi quay về
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !$('#man-camera').classList.contains('an') && !this.luong) {
        this.batLuong().then(() => { this.chay = true; this.vongLap(); }).catch(() => {});
      }
    });
    window.addEventListener('resize', () => this.goc && this.ve());
  },
};

document.querySelectorAll('[data-lay-anh]').forEach((b) => (b.onclick = () => {
  nguonTL = !$('#man-tl').classList.contains('an');
  if (b.dataset.layAnh === 'chup' && Camera.hoTro()) { Camera.mo(); return; }
  const o = b.dataset.layAnh === 'chup' ? $('#o-chup') : $('#o-chon');
  o.value = ''; o.click();
}));
$('#o-chup').onchange = (e) => e.target.files.length && nhanFile([...e.target.files]);
$('#o-chon').onchange = (e) => e.target.files.length && nhanFile([...e.target.files]);

/* ---------------- Danh sách tài liệu ---------------- */
let _urlDs = [];
async function veDanhSach() {
  const ds = (await CSDL.tatCa()).sort((a, b) => b.sua - a.sua);
  _urlDs.forEach((u) => URL.revokeObjectURL(u)); _urlDs = [];
  const hop = $('#ds-tai-lieu'); hop.innerHTML = '';
  $('#ds-trong').classList.toggle('an', ds.length > 0);
  ds.forEach((tl) => {
    const el = document.createElement('div'); el.className = 'the';
    const img = document.createElement('img');
    if (tl.trang[0]) { const u = URL.createObjectURL(tl.trang[0].anh); _urlDs.push(u); img.src = u; }
    const ttin = document.createElement('div');
    const ten = document.createElement('div'); ten.className = 'ten'; ten.textContent = tl.ten;
    const phu = document.createElement('div'); phu.className = 'phu';
    phu.textContent = `${tl.trang.length} trang · ${dinhDangNgay(tl.sua)}${tl.chu ? ' · có chữ' : ''}`;
    ttin.append(ten, phu); el.append(img, ttin);
    el.onclick = () => TaiLieu.mo(tl);
    hop.appendChild(el);
  });
}

/* ---------------- OCR bằng Tesseract.js ---------------- */
let _ocr = null, _tienDoOCR = null;
function taoOCR() {
  if (_ocr) return _ocr;
  const goc = new URL('./', location.href).href;
  _ocr = Tesseract.createWorker(['vie', 'eng'], 1, {
    workerPath: goc + 'lib/worker.min.js',
    corePath: goc + 'lib/tesseract-core',
    langPath: goc + 'lib/lang',
    workerBlobURL: false,   // để Service Worker phục vụ file khi offline
    cacheMethod: 'none',    // file ngôn ngữ đã nằm trong bộ nhớ đệm của app
    gzip: true,
    logger: (m) => _tienDoOCR && _tienDoOCR(m),
  }).then(async (w) => {
    await w.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300' });
    return w;
  }).catch((e) => { _ocr = null; throw e; });
  return _ocr;
}
function tienDo(phan, chu) {
  const h = $('#tl-tien-do'); h.classList.remove('an');
  h.querySelector('div').style.width = Math.round(phan * 100) + '%';
  h.querySelector('span').textContent = chu;
}
$('#tl-ocr').onclick = async () => {
  const tl = TaiLieu.hien; if (!tl || !tl.trang.length) return;
  const lamLai = $('#tl-ocr-lai').checked;
  const can = tl.trang.filter((t) => lamLai || !t.dong);
  if (!can.length) { bao('Các trang đã nhận dạng xong'); return; }
  $('#tl-ocr').disabled = true;
  try {
    tienDo(0, 'Đang khởi động bộ nhận dạng…');
    let so = 0;
    _tienDoOCR = (m) => {
      if (m.status === 'recognizing text') tienDo((so + m.progress) / can.length, `Trang ${so + 1}/${can.length}: ${Math.round(m.progress * 100)}%`);
      else if (so === 0) tienDo(0, 'Đang nạp dữ liệu tiếng Việt…');
    };
    const w = await taoOCR();
    for (const t of can) {
      const { data } = await w.recognize(t.anh, {}, { text: true, blocks: true });
      t.chu = (data.text || '').trim();
      // Giữ toạ độ từng chữ để tạo lớp chữ ẩn trong PDF
      t.dong = [];
      (data.blocks || []).forEach((b) => b.paragraphs.forEach((p) => p.lines.forEach((l) => {
        const tu = l.words.filter((x) => x.text.trim()).map((x) => ({ t: x.text, b: x.bbox }));
        if (tu.length) t.dong.push({ b: l.bbox, tu });
      })));
      so++;
      await TaiLieu.luu();
    }
    tienDo(1, 'Xong ✓');
    TaiLieu.ve();
  } catch (e) {
    console.error(e); bao('Lỗi OCR: ' + (e.message || e), 5000);
  } finally {
    _tienDoOCR = null; $('#tl-ocr').disabled = false;
    setTimeout(() => $('#tl-tien-do').classList.add('an'), 1500);
  }
};

// Người dùng sửa chữ trong ô → lưu lại theo từng trang
$('#tl-chu').addEventListener('change', async () => {
  const tl = TaiLieu.hien; const v = $('#tl-chu').value;
  if (tl.trang.length === 1) tl.trang[0].chu = v.trim();
  else {
    const phan = v.split(/^--- Trang \d+ ---\n?/m).slice(1);
    if (phan.length === tl.trang.length) phan.forEach((p, i) => (tl.trang[i].chu = p.trim()));
    else { bao('Giữ nguyên các dòng "--- Trang N ---" để lưu đúng từng trang'); return; }
  }
  await TaiLieu.luu(); bao('Đã lưu chữ');
});

/* ---------------- Xuất PDF / TXT, chia sẻ ---------------- */
let _fontB64 = null;
async function napFont() {
  if (_fontB64) return _fontB64;
  const buf = await (await fetch('fonts/DejaVuSans-vi.ttf')).arrayBuffer();
  let s = ''; const u = new Uint8Array(buf);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return (_fontB64 = btoa(s));
}
function blobSangDataURL(b) {
  return new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(b); });
}
async function taoPDF(tl) {
  const { jsPDF } = window.jspdf;
  const RONG = 595.28; // khổ A4 ngang theo pt; chiều cao theo tỉ lệ trang
  let pdf = null;
  const font = await napFont();
  for (const t of tl.trang) {
    const cao = RONG * t.cao / t.rong;
    const huong = cao >= RONG ? 'p' : 'l';
    if (!pdf) {
      pdf = new jsPDF({ unit: 'pt', format: [RONG, cao], orientation: huong, compress: true });
      pdf.addFileToVFS('DejaVuSans-vi.ttf', font);
      pdf.addFont('DejaVuSans-vi.ttf', 'DejaVu', 'normal');
    } else pdf.addPage([RONG, cao], huong);
    pdf.addImage(await blobSangDataURL(t.anh), 'JPEG', 0, 0, RONG, cao, undefined, 'FAST');
    if (t.dong) {
      // Lớp chữ ẩn đặt đúng vị trí từng từ → PDF tìm kiếm / bôi đen được
      pdf.setFont('DejaVu', 'normal');
      const k = RONG / t.rong;
      for (const d of t.dong) {
        const coChu = Math.max(4, (d.b.y1 - d.b.y0) * k * 0.85);
        pdf.setFontSize(coChu);
        for (const w of d.tu) {
          const rongTu = (w.b.x1 - w.b.x0) * k;
          const rongChu = pdf.getTextWidth(w.t) || 1;
          pdf.text(w.t, w.b.x0 * k, d.b.y1 * k - coChu * 0.18, {
            renderingMode: 'invisible', horizontalScale: rongTu / rongChu,
          });
        }
      }
    }
  }
  pdf.setProperties({ title: tl.ten, creator: 'Scan văn bản (offline)' });
  return pdf.output('blob');
}
function tenFile(tl, duoi) {
  // Bỏ dấu, ký tự lạ để tên file an toàn khi chia sẻ
  const s = tl.ten.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_');
  return (s || 'tai_lieu') + '.' + duoi;
}
async function chiaSe(blob, ten, kieu) {
  const file = new File([blob], ten, { type: kieu });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: ten }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  // Dự phòng: tải về
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = ten;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$('#tl-pdf').onclick = async () => {
  const tl = TaiLieu.hien; if (!tl.trang.length) return;
  cho(true, 'Đang tạo PDF…'); await ngu();
  let blob;
  try { blob = await taoPDF(tl); } catch (e) { console.error(e); bao('Lỗi tạo PDF: ' + e.message); }
  cho(false);
  if (blob) await chiaSe(blob, tenFile(tl, 'pdf'), 'application/pdf');
  if (blob && !tl.trang.some((t) => t.dong)) bao('Mẹo: bấm "Nhận dạng chữ" trước để PDF tìm kiếm được', 4000);
};
$('#tl-txt').onclick = async () => {
  const v = TaiLieu.vanBan(); if (!v) { bao('Chưa có chữ, hãy bấm Nhận dạng chữ'); return; }
  await chiaSe(new Blob(['\ufeff' + v], { type: 'text/plain;charset=utf-8' }), tenFile(TaiLieu.hien, 'txt'), 'text/plain');
};
$('#tl-chep').onclick = async () => {
  const v = $('#tl-chu').value; if (!v) { bao('Chưa có chữ'); return; }
  try { await navigator.clipboard.writeText(v); bao('Đã chép vào bộ nhớ tạm'); }
  catch { $('#tl-chu').select(); document.execCommand('copy'); bao('Đã chép'); }
};
$('#tl-ten').addEventListener('change', async () => {
  TaiLieu.hien.ten = $('#tl-ten').value.trim() || TaiLieu.hien.ten; await TaiLieu.luu();
});
$('#tl-ve').onclick = () => { hienMan('man-ds'); veDanhSach(); };
$('#tl-xoa').onclick = async () => {
  const tl = TaiLieu.hien;
  if (!confirm(`Xoá tài liệu "${tl.ten}" (${tl.trang.length} trang)? Không khôi phục được.`)) return;
  await CSDL.xoa(tl.id); TaiLieu.hien = null; hienMan('man-ds'); veDanhSach();
};

/* ---------------- Khởi động ---------------- */
Cat.ganSuKien();
Camera.ganSuKien();
veDanhSach();
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Không đăng ký được SW', e));
}
const tt = $('#tt-thu-vien');
tt.textContent = 'Đang nạp bộ xử lý ảnh…';
napOpenCV().then(() => { tt.textContent = navigator.onLine ? 'Sẵn sàng' : 'Sẵn sàng (offline)'; })
  .catch(() => { tt.textContent = 'Lỗi nạp OpenCV'; });
window.addEventListener('online', () => (tt.textContent = 'Sẵn sàng'));
window.addEventListener('offline', () => (tt.textContent = 'Sẵn sàng (offline)'));
