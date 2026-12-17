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

// Tự dò viền tờ giấy: trả về 4 góc (toạ độ ảnh gốc) hoặc null
function doVien(canvas) {
  const cv = window.cv;
  const tl = 700 / Math.max(canvas.width, canvas.height);
  const src = cv.imread(canvas), nho = new cv.Mat(), xam = new cv.Mat(), bien = new cv.Mat();
  const contours = new cv.MatVector(), hier = new cv.Mat();
  const k = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  let ketQua = null;
  try {
    cv.resize(src, nho, new cv.Size(0, 0), tl, tl, cv.INTER_AREA);
    cv.cvtColor(nho, xam, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(xam, xam, new cv.Size(5, 5), 0);
    // Đóng hình thái học để xoá chữ bên trong tờ giấy, chỉ giữ mép giấy
    cv.morphologyEx(xam, xam, cv.MORPH_CLOSE, k, new cv.Point(-1, -1), 3);
    cv.Canny(xam, bien, 30, 120);
    cv.dilate(bien, bien, k);
    cv.findContours(bien, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const dienTichAnh = nho.rows * nho.cols;
    let tot = 0;
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const dt = cv.contourArea(c);
      if (dt > dienTichAnh * 0.15 && dt > tot) {
        const xap = new cv.Mat();
        cv.approxPolyDP(c, xap, 0.02 * cv.arcLength(c, true), true);
        if (xap.rows === 4 && cv.isContourConvex(xap)) {
          tot = dt;
          ketQua = [];
          for (let j = 0; j < 4; j++) ketQua.push({ x: xap.data32S[j * 2] / tl, y: xap.data32S[j * 2 + 1] / tl });
        } else if (!ketQua || dt > tot * 1.5) {
          // Không ra tứ giác rõ: dùng hình chữ nhật xoay bao quanh làm phương án dự phòng
          const r = cv.minAreaRect(c);
          const pts = cv.RotatedRect.points(r);
          if (dt > dienTichAnh * 0.25 && !ketQua) {
            ketQua = pts.map((p) => ({ x: p.x / tl, y: p.y / tl }));
          }
        }
        xap.delete();
      }
      c.delete();
    }
  } finally {
    [src, nho, xam, bien, contours, hier, k].forEach((m) => m.delete());
  }
  if (!ketQua) return null;
  // Giới hạn góc trong khung ảnh
  ketQua = ketQua.map((p) => ({
    x: Math.max(0, Math.min(canvas.width, p.x)), y: Math.max(0, Math.min(canvas.height, p.y)),
  }));
  return sapGoc(ketQua);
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

// Nắn phẳng theo 4 góc + xoay + áp bộ lọc. Trả về canvas kết quả.
function xuLyTrang(canvas, goc, xoay, loc) {
  const cv = window.cv;
  const [tl, tr, br, bl] = goc;
  let w = Math.round(Math.max(khoangCach(tl, tr), khoangCach(bl, br)));
  let h = Math.round(Math.max(khoangCach(tl, bl), khoangCach(tr, br)));
  const tlMax = Math.min(1, KICH_THUOC_TOI_DA / Math.max(w, h));
  w = Math.max(10, Math.round(w * tlMax)); h = Math.max(10, Math.round(h * tlMax));
  const src = cv.imread(canvas), phang = new cv.Mat();
  const mSrc = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
  const mDst = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  const M = cv.getPerspectiveTransform(mSrc, mDst);
  cv.warpPerspective(src, phang, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
  [src, mSrc, mDst, M].forEach((m) => m.delete());

  // Xoay theo bội số 90°
  const buoc = ((xoay % 360) + 360) % 360 / 90;
  if (buoc) {
    const ma = [null, cv.ROTATE_90_CLOCKWISE, cv.ROTATE_180, cv.ROTATE_90_COUNTERCLOCKWISE][buoc];
    cv.rotate(phang, phang, ma);
  }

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
      const out = xuLyTrang(this.dang.canvas, this.dang.goc, this.dang.xoay, this.dang.loc);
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
      const out = xuLyTrang(d.canvas, d.goc, d.xoay, d.loc);
      const anhRa = await canvasSangBlob(out);
      const trang = {
        id: d.trangId || taoId(), goc_anh: d.blob, goc: d.goc, xoay: d.xoay, loc: d.loc,
        anh: anhRa, rong: out.width, cao: out.height, chu: '', dong: null,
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
      Cat.batDau([{ canvas, blob: t.goc_anh, goc: t.goc, xoay: t.xoay, loc: t.loc, trangId: t.id }], () => this.mo(this.hien));
      return;
    } else return;
    await this.luu(); this.ve();
  },
};

/* ---------------- Lấy ảnh từ camera / thư viện ---------------- */
async function nhanFile(files) {
  const ds = [];
  cho(true, 'Đang đọc ảnh…');
  try {
    await napOpenCV();
    for (const f of files) {
      const canvas = await docAnh(f);
      await ngu();
      const goc = doVien(canvas) || gocCaAnh(canvas.width, canvas.height);
      // Lưu bản thu nhỏ của ảnh gốc để có thể chỉnh lại góc về sau
      const blob = await canvasSangBlob(canvas, 'image/jpeg', 0.9);
      ds.push({ canvas, blob, goc, xoay: 0, loc: 'mau' });
    }
  } catch (e) { console.error(e); bao('Không đọc được ảnh: ' + e.message); }
  cho(false);
  if (!ds.length) return;
  const dangTrongTL = !$('#man-tl').classList.contains('an');
  if (!dangTrongTL) TaiLieu.hien = null; // từ màn danh sách → tạo tài liệu mới
  Cat.batDau(ds, (huy) => {
    if (TaiLieu.hien && TaiLieu.hien.trang.length) TaiLieu.mo(TaiLieu.hien);
    else { hienMan('man-ds'); veDanhSach(); }
  });
}
document.querySelectorAll('[data-lay-anh]').forEach((b) => (b.onclick = () => {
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
