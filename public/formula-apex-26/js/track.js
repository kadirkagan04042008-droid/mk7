// Formula Apex 26 — Pist modeli (saf matematik, tarayıcı ve Node'da çalışır)
// Merkez hattı doğrulanmış pist verisinden, yay uzunluğuna göre örneklenmiş
// kapalı bir spline olarak kurulur. Yol yüzeyi, çarpışma ve yarış çizgisi
// bu modelden hesaplanır; yapay zekâ ile üretilmiş bir pist mesh'ine dayanmaz.

export const STREET_CIRCUITS = new Set(['monaco', 'baku', 'singapore', 'lasvegas', 'miami', 'madrid', 'melbourne', 'montreal']);

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

function catmullCentripetal(p0, p1, p2, p3, steps, out) {
  const alpha = 0.5;
  const d = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6, alpha);
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  for (let k = 0; k < steps; k++) {
    const t = t1 + (t2 - t1) * (k / steps);
    const pt = [0, 0];
    for (let c = 0; c < 2; c++) {
      const A1 = (t1 - t) / (t1 - t0) * p0[c] + (t - t0) / (t1 - t0) * p1[c];
      const A2 = (t2 - t) / (t2 - t1) * p1[c] + (t - t1) / (t2 - t1) * p2[c];
      const A3 = (t3 - t) / (t3 - t2) * p2[c] + (t - t2) / (t3 - t2) * p3[c];
      const B1 = (t2 - t) / (t2 - t0) * A1 + (t - t0) / (t2 - t0) * A2;
      const B2 = (t3 - t) / (t3 - t1) * A2 + (t - t1) / (t3 - t1) * A3;
      pt[c] = (t2 - t) / (t2 - t1) * B1 + (t - t1) / (t2 - t1) * B2;
    }
    out.push(pt);
  }
}

function resampleClosed(poly, targetDs) {
  const n = poly.length;
  const cum = [0];
  for (let i = 0; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    cum.push(cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const L = cum[n];
  const N = Math.max(16, Math.round(L / targetDs));
  const ds = L / N;
  const out = [];
  let seg = 0;
  for (let k = 0; k < N; k++) {
    const s = k * ds;
    while (cum[seg + 1] < s) seg++;
    const t = (s - cum[seg]) / ((cum[seg + 1] - cum[seg]) || 1);
    const a = poly[seg], b = poly[(seg + 1) % n];
    out.push([lerp(a[0], b[0], t), lerp(a[1], b[1], t)]);
  }
  return { pts: out, L };
}

function gaussianSmoothClosed(arr, sigmaSamples, dims) {
  const n = arr.length;
  const r = Math.ceil(sigmaSamples * 3);
  const w = [];
  let sum = 0;
  for (let k = -r; k <= r; k++) { const v = Math.exp(-(k * k) / (2 * sigmaSamples * sigmaSamples)); w.push(v); sum += v; }
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    if (dims) {
      const acc = new Array(dims).fill(0);
      for (let k = -r; k <= r; k++) { const p = arr[(i + k + n) % n]; for (let c = 0; c < dims; c++) acc[c] += p[c] * w[k + r]; }
      out[i] = acc.map(v => v / sum);
    } else {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += arr[(i + k + n) % n] * w[k + r];
      out[i] = acc / sum;
    }
  }
  return out;
}

// Periyodik keypoint enterpolasyonu (fraction -> değer), Catmull-Rom
function periodicKeys(keys, frac) {
  if (!keys || keys.length === 0) return 0;
  const k = keys.slice().sort((a, b) => a[0] - b[0]);
  if (k[0][0] > 0) k.unshift([0, k[k.length - 1][1]]);
  if (k[k.length - 1][0] < 1) k.push([1, k[0][1]]);
  let i = 0;
  while (i < k.length - 2 && k[i + 1][0] < frac) i++;
  const f0 = k[i][0], f1 = k[i + 1][0];
  const t = (frac - f0) / ((f1 - f0) || 1);
  const v1 = k[i][1], v2 = k[i + 1][1];
  const v0 = i > 0 ? k[i - 1][1] : v1;
  const v3 = i + 2 < k.length ? k[i + 2][1] : v2;
  const t2 = t * t, t3 = t2 * t;
  // Catmull-Rom with clamped overshoot
  const v = 0.5 * ((2 * v1) + (-v0 + v2) * t + (2 * v0 - 5 * v1 + 4 * v2 - v3) * t2 + (-v0 + 3 * v1 - 3 * v2 + v3) * t3);
  const lo = Math.min(v1, v2) - Math.abs(v2 - v1) * 0.25, hi = Math.max(v1, v2) + Math.abs(v2 - v1) * 0.25;
  return clamp(v, lo, hi);
}

function segIntersect(a, b, c, d) {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { t, u };
  return null;
}

export class SpatialHash {
  constructor(cell) { this.cell = cell; this.map = new Map(); }
  key(x, z) { return (Math.floor(x / this.cell) * 73856093) ^ (Math.floor(z / this.cell) * 19349663); }
  add(x, z, v) { const k = this.key(x, z); let a = this.map.get(k); if (!a) { a = []; this.map.set(k, a); } a.push(v); }
  query(x, z, r, cb) {
    const c = this.cell, x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), z0 = Math.floor((z - r) / c), z1 = Math.floor((z + r) / c);
    for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
      const a = this.map.get((i * 73856093) ^ (j * 19349663));
      if (a) for (const v of a) cb(v);
    }
  }
}

export class Track {
  constructor(def, opts = {}) {
    this.def = def;
    this.id = def.id;
    this.name = def.name;
    this.street = STREET_CIRCUITS.has(def.id);
    this.ds = opts.ds || 2.0;
    this.repairs = [];
    this.build();
  }

  build() {
    const def = this.def;
    // 1) Centripetal Catmull-Rom ile yoğun kapalı eğri (sivri uç ve kendini kesme yok)
    const P = def.points;
    const n = P.length;
    const dense = [];
    for (let i = 0; i < n; i++) {
      const seg = Math.hypot(P[(i + 1) % n][0] - P[i][0], P[(i + 1) % n][1] - P[i][1]);
      catmullCentripetal(P[(i - 1 + n) % n], P[i], P[(i + 1) % n], P[(i + 2) % n], Math.max(4, Math.ceil(seg / 1.0)), dense);
    }
    // 2) Yay uzunluğuna göre eşit aralıklı örnekleme
    let { pts } = resampleClosed(dense, this.ds);
    // 3) GPS gürültüsünü hafifçe yumuşat (eğrilik sıçramalarını önler), sonra yeniden örnekle
    pts = gaussianSmoothClosed(pts, 3, 2);
    let res = resampleClosed(pts, this.ds);
    // 4) Resmi pist uzunluğuna ölçekle
    const target = def.lengthOfficial || res.L;
    const sc = target / res.L;
    let cx = 0, cz = 0;
    for (const p of res.pts) { cx += p[0]; cz += p[1]; }
    cx /= res.pts.length; cz /= res.pts.length;
    pts = res.pts.map(p => [cx + (p[0] - cx) * sc, cz + (p[1] - cz) * sc]);
    res = resampleClosed(pts, this.ds);
    // Başlangıç çizgisini (orijinal ilk nokta) 0. örnek yap
    const p0 = P[0];
    let best = 0, bd = Infinity;
    res.pts.forEach((p, i) => { const d = (p[0] - p0[0]) ** 2 + (p[1] - p0[1]) ** 2; if (d < bd) { bd = d; best = i; } });
    pts = res.pts.slice(best).concat(res.pts.slice(0, best));
    this.L = res.L;
    this.N = pts.length;
    this.ds = this.L / this.N;
    const N = this.N, ds = this.ds;
    this.x = new Float64Array(N); this.z = new Float64Array(N); this.y = new Float64Array(N);
    for (let i = 0; i < N; i++) { this.x[i] = pts[i][0]; this.z[i] = pts[i][1]; }

    // 5) Tanjant ve işaretli eğrilik (pozitif = sola dönüş)
    this.tx = new Float64Array(N); this.tz = new Float64Array(N);
    this.kappa = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const a = (i - 1 + N) % N, b = (i + 1) % N;
      const dx = this.x[b] - this.x[a], dz = this.z[b] - this.z[a];
      const l = Math.hypot(dx, dz) || 1;
      this.tx[i] = dx / l; this.tz[i] = dz / l;
    }
    const K = 3;
    const rawK = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const a = (i - K + N) % N, b = (i + K) % N;
      const ax = this.tx[a], az = this.tz[a], bx = this.tx[b], bz = this.tz[b];
      const cross = az * bx - ax * bz; // y bileşeni
      const dot = ax * bx + az * bz;
      rawK[i] = Math.atan2(cross, dot) / (2 * K * ds);
    }
    this.kappa = Float64Array.from(gaussianSmoothClosed(Array.from(rawK), 2));

    // 6) Yükseklik (anahtar noktalardan) — yumuşatılmış
    let elev = new Array(N);
    for (let i = 0; i < N; i++) elev[i] = periodicKeys(def.elevation, i / N);
    elev = gaussianSmoothClosed(elev, 40 / ds);
    // 7) Köprü / alt geçit tespiti: kendini kesen kesimler
    this.crossings = this.findCrossings();
    for (const c of this.crossings) {
      // sonraki kesimi (yüksek s) üstten geçir; en az 8 m dikey fark
      const hi = c.j, lo = c.i;
      const need = 8.0 - (elev[hi] - elev[lo]);
      if (need > 0) {
        const halfSpan = Math.max(260, need * 30) / ds; // en fazla ~%3.5 eğim
        for (let k = -Math.ceil(halfSpan); k <= Math.ceil(halfSpan); k++) {
          const idx = (hi + k + N) % N;
          const w = 0.5 * (1 + Math.cos(Math.PI * clamp(k / halfSpan, -1, 1)));
          elev[idx] += need * w;
        }
        this.repairs.push(`Kesişim ${Math.round(lo * ds)} m / ${Math.round(hi * ds)} m: üst geçit ${need.toFixed(1)} m yükseltildi`);
      }
      c.upper = hi; c.lower = lo;
    }
    for (let i = 0; i < N; i++) this.y[i] = elev[i];
    for (const c of this.crossings) c.dy = this.y[c.upper] - this.y[c.lower];

    // 8) Eğim (banking) — dönüş yönüne göre dış kenar yukarı
    let bank = new Array(N);
    for (let i = 0; i < N; i++) bank[i] = periodicKeys(def.banking, i / N) * Math.PI / 180;
    bank = gaussianSmoothClosed(bank, 25 / ds);
    // dönüş yönü uzun pencerede (±150 m) belirlenir; işaretli eğim tekrar yumuşatılır
    const kLong = gaussianSmoothClosed(Array.from(this.kappa), 75 / ds);
    let signed = new Array(N);
    for (let i = 0; i < N; i++) signed[i] = Math.sign(kLong[i]) * bank[i];
    signed = gaussianSmoothClosed(signed, 30 / ds);
    this.bank = Float64Array.from(signed);

    // 9) Genişlik
    this.halfW = new Float64Array(N).fill((def.width || 12) / 2);
    // İç kenar katlanmasını önle: yarı genişlik < yarıçap
    for (let i = 0; i < N; i++) {
      const R = 1 / Math.max(1e-6, Math.abs(this.kappa[i]));
      if (this.halfW[i] > R * 0.8) { this.halfW[i] = R * 0.8; }
    }
    // Birbirine çok yakın paralel kesimler (köprü değilse): aralarında en az 1.2 m duvar boşluğu bırak
    this.hash = new SpatialHash(24);
    for (let i = 0; i < N; i++) this.hash.add(this.x[i], this.z[i], i);
    let narrowed = 0;
    const hw2 = Float64Array.from(this.halfW);
    for (let i = 0; i < N; i++) {
      this.hash.query(this.x[i], this.z[i], 20, j => {
        const gap = Math.min(Math.abs(i - j), N - Math.abs(i - j)) * ds;
        if (gap < 90 || this.isCrossingPair(i, j)) return;
        const D = Math.hypot(this.x[j] - this.x[i], this.z[j] - this.z[i]);
        const need = (D - 1.2) / 2;
        if (hw2[i] > need) { hw2[i] = Math.max(3.2, need); narrowed++; }
      });
    }
    if (narrowed) {
      const sm = gaussianSmoothClosed(Array.from(hw2), 10 / ds);
      for (let i = 0; i < N; i++) this.halfW[i] = Math.min(this.halfW[i], sm[i], hw2[i] + 0.3);
      this.repairs.push(`${narrowed} örnekte bitişik kesimler arasında duvar boşluğu için pist daraltıldı`);
    }

    // 10) Kerb, kaçış alanı, bariyer
    this.buildRoadside();
    // 11) Pit yolu
    this.buildPitLane();
    // 12) Grid, sektörler, aktif aero bölgeleri, fren tabelaları
    this.buildMarkers();
    // 13) Yarış çizgisi
    this.buildRacingLine();
    // Hızlı konum araması
    this.hash = new SpatialHash(24);
    for (let i = 0; i < N; i++) this.hash.add(this.x[i], this.z[i], i);
  }

  isCrossingPair(i, j) {
    const N = this.N, ds = this.ds;
    const near = (a, b) => Math.min(Math.abs(a - b), N - Math.abs(a - b)) * ds < 350;
    for (const c of this.crossings || []) if ((near(c.i, i) && near(c.j, j)) || (near(c.j, i) && near(c.i, j))) return true;
    return false;
  }

  findCrossings() {
    const N = this.N, ds = this.ds;
    const h = new SpatialHash(30);
    for (let i = 0; i < N; i++) h.add(this.x[i], this.z[i], i);
    const found = [];
    const seen = new Set();
    for (let i = 0; i < N; i++) {
      const a = [this.x[i], this.z[i]], b = [this.x[(i + 1) % N], this.z[(i + 1) % N]];
      h.query(a[0], a[1], 8, j => {
        if (j === i) return;
        const gap = Math.min(Math.abs(i - j), N - Math.abs(i - j)) * ds;
        if (gap < 60) return;
        const c = [this.x[j], this.z[j]], d = [this.x[(j + 1) % N], this.z[(j + 1) % N]];
        if (segIntersect(a, b, c, d)) {
          const lo = Math.min(i, j), hi = Math.max(i, j);
          const key = Math.round(lo / 20) + ':' + Math.round(hi / 20);
          if (!seen.has(key)) { seen.add(key); found.push({ i: lo, j: hi }); }
        }
      });
    }
    return found;
  }

  // Bir örneğin bir tarafında (side=+1 sağ, -1 sol) başka bir pist kesimine olan güvenli mesafe
  sideClearance(i, side, maxR) {
    const N = this.N, ds = this.ds;
    const rx = -this.tz[i], rz = this.tx[i]; // sağ vektör (x,z) — T×up
    let best = maxR;
    this.hash.query(this.x[i], this.z[i], maxR + 20, j => {
      const gap = Math.min(Math.abs(i - j), N - Math.abs(i - j)) * ds;
      if (gap < 90) return;
      if (Math.abs(this.y[j] - this.y[i]) > 5.5 && this.isCrossingPair(i, j)) return; // köprü/alt geçit
      const dx = this.x[j] - this.x[i], dz = this.z[j] - this.z[i];
      const lat = (dx * rx + dz * rz) * side;
      if (lat <= 0) return;
      const D = Math.hypot(dx, dz);
      const free = (D - this.halfW[i] - this.halfW[j]) / 2 + this.halfW[i];
      if (free < best) best = free;
    });
    return best;
  }

  buildRoadside() {
    const N = this.N, ds = this.ds;
    this.hash = new SpatialHash(24);
    for (let i = 0; i < N; i++) this.hash.add(this.x[i], this.z[i], i);
    const kerb = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (Math.abs(this.kappa[i]) > 1 / 260) kerb[i] = 1;
    // kısa kerb parçalarını genişlet
    const kerbS = new Uint8Array(N);
    const ext = Math.round(25 / ds);
    for (let i = 0; i < N; i++) if (kerb[i]) for (let k = -ext; k <= ext; k++) kerbS[(i + k + N) % N] = 1;
    this.kerb = kerbS;
    this.kerbW = 1.3;
    const baseRun = this.street ? 2.2 : 16;
    this.edgeL = new Float64Array(N); this.edgeR = new Float64Array(N); // bariyerin merkezden uzaklığı
    this.gravelL = new Uint8Array(N); this.gravelR = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const k = this.kappa[i];
      const R = 1 / Math.max(1e-6, Math.abs(k));
      for (const side of [-1, 1]) {
        let run = baseRun;
        const outside = (k > 0 && side > 0) || (k < 0 && side < 0); // sola dönüşte dış taraf sağ
        if (!this.street && outside && Math.abs(k) > 1 / 300) run = baseRun + 10;
        let off = this.halfW[i] + (this.kerb[i] ? this.kerbW : 0) + run;
        // iç tarafta yarıçapı aşma (mesh katlanması)
        if (!outside && Math.abs(k) > 1e-4) off = Math.min(off, R * 0.85);
        off = Math.min(off, this.sideClearance(i, side, off));
        if (side < 0) this.edgeL[i] = off; else this.edgeR[i] = off;
        if (!this.street && outside && Math.abs(k) > 1 / 220) { if (side < 0) this.gravelL[i] = 1; else this.gravelR[i] = 1; }
      }
    }
    // Bariyeri sürekli yap: minimum filtre + yumuşatma
    const fix = (arr) => {
      const w = Math.round(14 / ds);
      const mn = new Float64Array(N);
      for (let i = 0; i < N; i++) { let m = Infinity; for (let k = -w; k <= w; k++) m = Math.min(m, arr[(i + k + N) % N]); mn[i] = m; }
      const sm = gaussianSmoothClosed(Array.from(mn), 5 / ds);
      for (let i = 0; i < N; i++) arr[i] = Math.min(sm[i], mn[i] + 0.6);
    };
    fix(this.edgeL); fix(this.edgeR);
    this.slopeLimitEdges();
    // Asla pist yüzeyine girmesin
    for (let i = 0; i < N; i++) {
      const minOff = this.halfW[i] + 0.6;
      if (this.edgeL[i] < minOff) { this.edgeL[i] = minOff; }
      if (this.edgeR[i] < minOff) { this.edgeR[i] = minOff; }
    }
  }

  // Bariyer ofsetinde ani basamak olmasın (görünmez duvar/ışınlanma önlemi)
  slopeLimitEdges() {
    const N = this.N, maxStep = this.ds * 0.3;
    for (const arr of [this.edgeL, this.edgeR]) {
      for (let pass = 0; pass < 3; pass++) {
        for (let c = 0; c < 2 * N; c++) { const i = c % N, j = (i + 1) % N; if (arr[j] > arr[i] + maxStep) arr[j] = arr[i] + maxStep; }
        for (let c = 2 * N; c > 0; c--) { const i = c % N, j = (i - 1 + N) % N; if (arr[j] > arr[i] + maxStep) arr[j] = arr[i] + maxStep; }
      }
    }
  }

  buildPitLane() {
    const N = this.N, ds = this.ds;
    const side = this.def.pitSide === 'left' ? -1 : 1;
    this.pitSide = side;
    // Pit yolu yalnız başlangıç düzlüğünde: ilk/son belirgin virajda biter
    const kLim = 1 / 260;
    let fwd = 0; while (fwd < this.L * 0.2 && Math.abs(this.kappa[this.idx(fwd)]) < kLim) fwd += this.ds;
    let bwd = 0; while (bwd < this.L * 0.2 && Math.abs(this.kappa[this.idx(this.L - bwd)]) < kLim) bwd += this.ds;
    const inLen = Math.max(200, Math.min(420, bwd - 15)), outLen = Math.max(160, Math.min(380, fwd - 15));
    const sIn = this.L - inLen, sOut = outLen;
    const blend = 110;
    this.pitWidth = 8;
    this.pit = { side, sIn, sOut, blend, speedLimit: 80 / 3.6, boxes: [] };
    const pitOff = new Float64Array(N);
    const full = this.halfW[0] + 3.2 + this.pitWidth / 2;
    for (let i = 0; i < N; i++) {
      const s = i * ds;
      const rel = s >= sIn ? s - this.L : s; // [-inLen, ...]
      let w = 0;
      if (rel >= -inLen && rel <= outLen) {
        const a = clamp((rel + inLen) / blend, 0, 1), b = clamp((outLen - rel) / blend, 0, 1);
        const sm = t => t * t * (3 - 2 * t);
        w = Math.min(sm(a), sm(b));
      }
      pitOff[i] = w * full;
    }
    // Pit yolu bariyerin dışına itilir; iç tarafta bitişik pist kesimi varsa kısalt
    let ok = true;
    for (let i = 0; i < N; i++) {
      if (pitOff[i] <= 0) continue;
      const need = pitOff[i] + this.pitWidth / 2 + 1;
      const clear = this.sideClearance(i, side, need + 5);
      if (clear < need) ok = false;
      if (side > 0) this.edgeR[i] = Math.max(this.edgeR[i], need); else this.edgeL[i] = Math.max(this.edgeL[i], need);
    }
    this.pitOffset = pitOff;
    this.pit.ok = ok;
    this.slopeLimitEdges();
    // Pit kutuları: başlangıç çizgisi çevresinde, pit yolu tamamen açıkken
    const boxes = [];
    const spacing = 15;
    const startS = -inLen + blend + 40;
    for (let k = 0; k < 11; k++) {
      let s = startS + k * spacing;
      if (s < 0) s += this.L;
      boxes.push({ s, d: side * (full + this.pitWidth * 0.25) });
    }
    this.pit.boxes = boxes;
    this.pit.laneD = side * full;
  }

  buildMarkers() {
    const N = this.N, ds = this.ds, L = this.L;
    this.sectors = [L / 3, (2 * L) / 3];
    // Grid
    this.grid = [];
    for (let k = 0; k < 22; k++) {
      let s = -(12 + 8 * k);
      s = (s + L) % L;
      const i = Math.round(s / ds) % N;
      const off = Math.min(this.halfW[i] * 0.45, 3);
      this.grid.push({ s, d: (k % 2 === 0 ? -1 : 1) * off * this.pitSide * -1 });
    }
    // Aktif aero "Düz Mod" bölgeleri: uzun düşük eğrilikli kesimler
    const straight = new Uint8Array(N);
    for (let i = 0; i < N; i++) straight[i] = Math.abs(this.kappa[i]) < 1 / 700 ? 1 : 0;
    const zones = [];
    let i0 = -1;
    // döngüyü düz olmayan bir noktadan başlat
    let start = 0; while (start < N && straight[start]) start++;
    for (let c = 0; c <= N; c++) {
      const i = (start + c) % N;
      const st = c < N && straight[i];
      if (st && i0 < 0) i0 = c;
      if (!st && i0 >= 0) {
        const len = (c - i0) * ds;
        if (len >= 380) {
          const a = ((start + i0) % N) * ds + 60;
          const b = ((start + c) % N) * ds - 130;
          zones.push([(a + L) % L, (b + L) % L]);
        }
        i0 = -1;
      }
    }
    this.aeroZones = zones;
    // Fren noktası tabelaları: yüksek eğrilikten önce gelen düzlükler
    this.brakeBoards = [];
    for (const z of zones) {
      const end = z[1] + 130;
      for (const m of [150, 100, 50]) this.brakeBoards.push({ s: (end - m + L) % L, label: String(m) });
    }
  }

  inZone(s, zones) {
    for (const [a, b] of zones) {
      if (a <= b ? (s >= a && s <= b) : (s >= a || s <= b)) return true;
    }
    return false;
  }

  buildRacingLine() {
    const N = this.N;
    const off = new Float64Array(N);
    const lim = new Float64Array(N);
    for (let i = 0; i < N; i++) lim[i] = Math.max(0, this.halfW[i] - 1.4);
    // Minimum-eğrilik yaklaşımı: komşulara göre doğrusal hale getirme (çok ölçekli)
    const px = (i, o) => this.x[i] - this.tz[i] * o;
    const pz = (i, o) => this.z[i] + this.tx[i] * o;
    for (const step of [24, 12, 6, 3]) {
      for (let it = 0; it < 60; it++) {
        for (let i = 0; i < N; i++) {
          const a = (i - step + N) % N, b = (i + step) % N;
          const mx = (px(a, off[a]) + px(b, off[b])) / 2, mz = (pz(a, off[a]) + pz(b, off[b])) / 2;
          // mx,mz'yi bu kesitin lateral eksenine yansıt
          const rx = -this.tz[i], rz = this.tx[i];
          const o = (mx - this.x[i]) * rx + (mz - this.z[i]) * rz;
          off[i] = clamp(lerp(off[i], o, 0.6), -lim[i], lim[i]);
        }
      }
    }
    this.lineOff = Float64Array.from(gaussianSmoothClosed(Array.from(off), 1.5));
    for (let i = 0; i < N; i++) this.lineOff[i] = clamp(this.lineOff[i], -lim[i], lim[i]);
    // Yarış çizgisinin eğriliği
    this.lineK = new Float64Array(N);
    const K = 4;
    for (let i = 0; i < N; i++) {
      const a = (i - K + N) % N, b = (i + K) % N;
      const ax = px(i, this.lineOff[i]) - px(a, this.lineOff[a]), az = pz(i, this.lineOff[i]) - pz(a, this.lineOff[a]);
      const bx = px(b, this.lineOff[b]) - px(i, this.lineOff[i]), bz = pz(b, this.lineOff[b]) - pz(i, this.lineOff[i]);
      const la = Math.hypot(ax, az) || 1, lb = Math.hypot(bx, bz) || 1;
      const cr = (az * bx - ax * bz) / (la * lb), dt = (ax * bx + az * bz) / (la * lb);
      this.lineK[i] = Math.atan2(cr, dt) / ((la + lb) / 2);
    }
    this.lineK = Float64Array.from(gaussianSmoothClosed(Array.from(this.lineK), 2));
  }

  // ---- Sorgular ----
  idx(s) { const N = this.N; let i = Math.floor(s / this.ds) % N; if (i < 0) i += N; return i; }
  wrapS(s) { const L = this.L; return ((s % L) + L) % L; }

  // s ve lateral d -> dünya konumu ve çerçeve
  frameAt(s, d = 0, out = {}) {
    s = this.wrapS(s);
    const N = this.N, f = s / this.ds, i = Math.floor(f) % N, j = (i + 1) % N, t = f - Math.floor(f);
    const x = lerp(this.x[i], this.x[j], t), z = lerp(this.z[i], this.z[j], t);
    let tx = lerp(this.tx[i], this.tx[j], t), tz = lerp(this.tz[i], this.tz[j], t);
    const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
    // kübik Hermite: yükseklik ve eğimde sürekli türev (adım geçişlerinde sıçrama yok)
    const h = this.ds, ip = (i - 1 + N) % N, jn = (j + 1) % N;
    const herm = (arr) => {
      const p0 = arr[i], p1 = arr[j], m0 = (arr[j] - arr[ip]) / 2, m1 = (arr[jn] - arr[i]) / 2;
      const t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1;
    };
    const yc = herm(this.y);
    const bank = herm(this.bank);
    const rx = -tz, rz = tx;
    out.x = x + rx * d; out.z = z + rz * d;
    out.y = yc + d * Math.sin(bank);
    out.tx = tx; out.tz = tz; out.rx = rx; out.rz = rz; out.bank = bank;
    { const m0 = (this.y[j] - this.y[ip]) / (2 * h), m1 = (this.y[jn] - this.y[i]) / (2 * h); out.grade = m0 + (m1 - m0) * t; }
    out.i = i; out.s = s;
    return out;
  }

  // Dünya (x,z) -> pist koordinatı; hint son bilinen indeks (köprülerde doğru katmanı seçer)
  locate(x, z, hint = -1, out = {}) {
    const N = this.N;
    let best = -1, bd = Infinity;
    if (hint >= 0) {
      for (let k = -30; k <= 30; k++) {
        const i = (hint + k + N) % N;
        const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
      if (bd > 60 * 60) best = -1;
    }
    if (best < 0) {
      bd = Infinity;
      this.hash.query(x, z, 60, i => { const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2; if (d < bd) { bd = d; best = i; } });
      if (best < 0) for (let i = 0; i < N; i++) { const d = (this.x[i] - x) ** 2 + (this.z[i] - z) ** 2; if (d < bd) { bd = d; best = i; } }
    }
    // segment üzerine izdüşüm
    const i = best;
    const dx = x - this.x[i], dz = z - this.z[i];
    const along = dx * this.tx[i] + dz * this.tz[i];
    const s = this.wrapS(i * this.ds + along);
    const f = this.frameAt(s, 0, out);
    const d = (x - f.x) * f.rx + (z - f.z) * f.rz;
    out.d = d;
    out.y = f.y + d * Math.sin(f.bank);
    out.i = this.idx(s);
    return out;
  }

  // Yüzey türü
  surfaceAt(i, d) {
    const hw = this.halfW[i];
    const ad = Math.abs(d);
    const pitD = this.pitOffset[i];
    if (pitD > 0) {
      const pd = Math.abs(d - this.pitSide * pitD);
      if (pd < this.pitWidth / 2 + 0.2) return 'pit';
    }
    if (ad <= hw) return 'asphalt';
    if (this.kerb[i] && ad <= hw + this.kerbW) return 'kerb';
    const edge = d < 0 ? this.edgeL[i] : this.edgeR[i];
    if (ad >= edge) return 'wall';
    const grav = d < 0 ? this.gravelL[i] : this.gravelR[i];
    if (grav && ad > hw + this.kerbW + 1.5) return 'gravel';
    if (this.street) return 'runoff';
    return ad < hw + 4 ? 'runoff' : 'grass';
  }
}

export const SURFACE = {
  asphalt: { grip: 1.0, drag: 0, bump: 0 },
  pit: { grip: 0.95, drag: 0, bump: 0 },
  kerb: { grip: 0.9, drag: 20, bump: 0.6 },
  runoff: { grip: 0.85, drag: 30, bump: 0.1 },
  grass: { grip: 0.45, drag: 650, bump: 0.5 },
  gravel: { grip: 0.35, drag: 2600, bump: 1.0 },
  wall: { grip: 0.5, drag: 0, bump: 0 },
};
