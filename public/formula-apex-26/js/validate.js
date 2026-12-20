// Formula Apex 26 — Otomatik pist doğrulama
// Geometri denetimleri + aynı fizik modeliyle otomatik test turları.
import { CarPhysics, PHYS_DT } from './physics.js';
import { AIDriver, buildSpeedProfile } from './ai.js';

const fmtS = (t, s) => `${Math.round(s)} m (%${(100 * s / t.L).toFixed(1)})`;

export function validateGeometry(track) {
  const issues = [];
  const N = track.N, ds = track.ds;
  const add = (sev, code, i, msg) => issues.push({ sev, code, s: Math.round(i * ds), msg: `${msg} @ ${fmtS(track, i * ds)}` });
  // 1) Geçersiz koordinat
  for (let i = 0; i < N; i++) {
    if (![track.x[i], track.y[i], track.z[i], track.halfW[i], track.edgeL[i], track.edgeR[i]].every(Number.isFinite)) add('hata', 'NaN', i, 'Geçersiz koordinat');
  }
  // 2) Bağlantı / eşit aralık / kapanış
  let maxGap = 0, minGap = Infinity;
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const g = Math.hypot(track.x[j] - track.x[i], track.z[j] - track.z[i]);
    maxGap = Math.max(maxGap, g); minGap = Math.min(minGap, g);
    if (g > ds * 1.6) add('hata', 'KOPUK', i, `Yol kesimi kopuk (${g.toFixed(2)} m)`);
    if (g < ds * 0.3) add('hata', 'DEJENERE', i, `Dejenere kesim (${g.toFixed(3)} m)`);
  }
  // 3) İç kenar katlanması (dejenere üçgen) — yarıçap > yarı genişlik
  for (let i = 0; i < N; i++) {
    const R = 1 / Math.max(1e-6, Math.abs(track.kappa[i]));
    if (R < track.halfW[i] + 0.5) add('hata', 'KATLANMA', i, `Yarıçap (${R.toFixed(1)} m) pist yarı genişliğinden küçük`);
    const inside = track.kappa[i] > 0 ? track.edgeL[i] : track.edgeR[i];
    if (inside > R * 0.98 && R < 200) add('uyarı', 'IC_KENAR', i, `İç kenar bariyeri yarıçapa çok yakın`);
  }
  // 4) Yükseklik: eğim ve ani sıçrama
  for (let i = 0; i < N; i++) {
    const a = track.y[(i - 1 + N) % N], b = track.y[i], c = track.y[(i + 1) % N];
    const grade = (c - a) / (2 * ds);
    const kv = (a - 2 * b + c) / (ds * ds);
    if (Math.abs(grade) > 0.2) add('hata', 'EGIM', i, `Aşırı eğim %${(grade * 100).toFixed(1)}`);
    if (Math.abs(kv) > 0.006) add('hata', 'SICRAMA', i, `Ani yükseklik değişimi (dikey eğrilik ${kv.toFixed(4)})`);
    const db = Math.abs(track.bank[(i + 1) % N] - track.bank[i]) / ds;
    if (db > 0.02) add('hata', 'BANKING', i, `Ani eğim (banking) değişimi`);
  }
  // 5) Üst üste binen asfalt (köprü dışı)
  const seen = new Set();
  for (let i = 0; i < N; i += 2) {
    track.hash.query(track.x[i], track.z[i], 30, j => {
      const gap = Math.min(Math.abs(i - j), N - Math.abs(i - j)) * ds;
      if (gap < 80) return;
      const D = Math.hypot(track.x[j] - track.x[i], track.z[j] - track.z[i]);
      const dy = Math.abs(track.y[j] - track.y[i]);
      if (D < track.halfW[i] + track.halfW[j] + 0.3) {
        const isBridge = track.crossings.some(c => (Math.abs(c.i - i) * ds < 400 && Math.abs(c.j - j) * ds < 400) || (Math.abs(c.j - i) * ds < 400 && Math.abs(c.i - j) * ds < 400));
        if (isBridge && dy >= 6.5) return;
        const key = Math.round(i / 25) + ':' + Math.round(j / 25);
        if (seen.has(key)) return; seen.add(key);
        add('hata', 'CAKISMA', i, `Asfalt başka kesimle çakışıyor (${Math.round(j * ds)} m, dikey fark ${dy.toFixed(1)} m)`);
      }
    });
  }
  // 6) Köprüler
  for (const c of track.crossings) {
    if (c.dy < 6.5) add('hata', 'KOPRU', c.upper, `Köprü açıklığı yetersiz (${c.dy.toFixed(1)} m)`);
  }
  // 7) Bariyerin yarış alanını kapatmaması
  for (let i = 0; i < N; i++) {
    if (track.edgeL[i] < track.halfW[i] + 0.5 || track.edgeR[i] < track.halfW[i] + 0.5) add('hata', 'BARIYER', i, 'Bariyer pist yüzeyine giriyor');
    const j = (i + 1) % N;
    if (Math.abs(track.edgeL[j] - track.edgeL[i]) > ds * 0.35 || Math.abs(track.edgeR[j] - track.edgeR[i]) > ds * 0.35) add('hata', 'BARIYER_ADIM', i, 'Bariyerde ani basamak (görünmez duvar riski)');
    const lo = track.lineOff[i];
    if (Math.abs(lo) > track.halfW[i]) add('hata', 'CIZGI', i, 'Yarış çizgisi pist dışında');
  }
  // 8) Pit yolu
  if (!track.pit.ok) add('uyarı', 'PIT', 0, 'Pit yolu bitişik bir kesime yakın');
  const p0 = track.pitOffset[track.idx(track.pit.sIn - 5)], p1 = track.pitOffset[track.idx(track.pit.sOut + 5)];
  if (p0 > 0.01 || p1 > 0.01) add('hata', 'PIT_BAGLANTI', 0, 'Pit giriş/çıkışı ana pistle bağlantılı değil');
  for (let i = 0; i < N; i++) {
    const a = track.pitOffset[i], b = track.pitOffset[(i + 1) % N];
    if (Math.abs(b - a) > 0.5) add('hata', 'PIT_KOPUK', i, 'Pit yolunda ani kayma');
  }
  // Uzunluk
  const lenErr = Math.abs(track.L - (track.def.lengthOfficial || track.L));
  if (lenErr > 5) add('uyarı', 'UZUNLUK', 0, `Uzunluk farkı ${lenErr.toFixed(1)} m`);
  return { issues, stats: { N, ds, minGap, maxGap, crossings: track.crossings.length } };
}

// Mesh üçgen denetimi (render tarafından üretilen pozisyon dizisi için)
export function validateMeshTriangles(positions, index) {
  let degenerate = 0, flipped = 0;
  const p = positions;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area = Math.hypot(nx, ny, nz) / 2;
    if (area < 1e-4) degenerate++;
    else if (ny / (2 * area) < 0.3) flipped++;
  }
  return { degenerate, flipped, triangles: index.length / 3 };
}

// Otomatik test turları: yarış çizgisi, merkez, sol kenar, sağ kenar, pit giriş/çıkış
export function simulateLaps(track, opts = {}) {
  const laps = opts.laps ?? 10;
  const plan = opts.plan || ['racing', 'racing', 'center', 'left', 'right', 'racing', 'pit', 'racing', 'racing', 'racing'];
  const issues = [];
  const car = new CarPhysics(track, { mode: 'sim', assists: { abs: true, tc: true, steer: true, autoGear: true }, fuel: 30, wearScale: 0 }); // geometri testi: lastik aşınması kapalı (aşınma testi değil)
  const profile = null;

  const ai = new AIDriver(car, null, track, { difficulty: 100, profile, rng: () => 0.99 });
  ai.mistakeTimer = 1e9;
  car.placeAt(track.wrapS(-30), 0);
  car.u = 20;
  const dt = PHYS_DT;
  let lap = 0, lapTime = 0, lastS = car.s;
  const lapTimes = [];
  let wallHits = 0, maxStep = 0, maxVA = 0, pitDone = false, pitEntered = false, pitExited = false;
  let t = 0;
  const maxT = laps * (track.L / 25) + 120;
  let prevX = car.x, prevZ = car.z, prevY = car.y, prevVy = 0, vyF = 0, vaF = 0, launchFlag = false;
  let stuck = 0;
  let sim_ring = null;
  const setMode = () => {
    const m = plan[lap % plan.length];
    ai.lineMode = m === 'pit' ? 'racing' : m;
    ai.updateProfile(true);
    if (m === 'pit' && !pitDone) { ai.pitPhase = 'entry'; ai.stopTarget = track.pit.boxes[0].s; }
  };
  setMode();
  while (lap < laps && t < maxT) {
    const inp = ai.computeInput(dt, { cars: [] });
    car.inPitLane = track.pitOffset[car.ti] > track.halfW[car.ti] + 1 && Math.abs(car.d - track.pit.laneD) < track.pitWidth;
    car.step(dt, inp);
    t += dt; lapTime += dt;
    // pit stop servis (test: 2 sn bekle)
    if (ai.pitPhase === 'lane') { pitEntered = true; }
    if (ai.pitPhase === 'lane' && ai.stopTarget != null && Math.abs(ai.wrapDs(car.s, ai.stopTarget)) < 3 && car.u < 0.8) {
      ai.pitPhase = 'stop'; ai._stopT = 2;
    }
    if (ai.pitPhase === 'stop') { ai._stopT -= dt; if (ai._stopT <= 0) { ai.pitPhase = 'exit'; ai.stopTarget = null; pitDone = true; car.newTyres('M'); } }
    if (ai.pitPhase === 'exit' && track.pitOffset[car.ti] < 0.05 && ai.wrapDs(track.pit.sOut, car.s) > 0) { ai.pitPhase = null; pitExited = true; car.pitLimiter = false; }
    // denetimler
    const step = Math.hypot(car.x - prevX, car.z - prevZ);
    maxStep = Math.max(maxStep, step / Math.max(0.1, car.speed * dt + 0.01));
    if (step > Math.max(1, car.speed * dt * 2 + 0.5)) issues.push({ sev: 'hata', code: 'ISINLANMA', s: Math.round(car.s), msg: `Araç ışınlandı (${step.toFixed(2)} m)` });
    // dikey hız/ivme 0.1 sn pencerede filtrelenir (gerçek fırlatma sürekli olur)
    const vy = (car.y - prevY) / dt;
    vyF = vyF * 0.92 + vy * 0.08;
    const va = (vyF - prevVy) / dt;
    vaF = vaF * 0.92 + va * 0.08;
    if (t > 1) maxVA = Math.max(maxVA, Math.abs(vaF));
    if (Math.abs(vaF) > 25 && t > 1 && !launchFlag) { launchFlag = true; issues.push({ sev: 'hata', code: 'FIRLAMA', s: Math.round(car.s), msg: `Dikey ivme sıçraması ${vaF.toFixed(0)} m/s² @ ${Math.round(car.s)} m` }); }
    if (Math.abs(vaF) < 10) launchFlag = false;
    prevVy = vyF; prevX = car.x; prevZ = car.z; prevY = car.y;
    if (!Number.isFinite(car.x + car.z + car.y + car.u)) { issues.push({ sev: 'hata', code: 'NaN', s: Math.round(car.s), msg: 'Fizik NaN üretti' }); break; }
    // yüzeyin altına düşme denetimi
    const f = track.frameAt(car.s, car.d);
    if (Math.abs(car.y - f.y) > 0.05) issues.push({ sev: 'hata', code: 'DUSME', s: Math.round(car.s), msg: `Araç yüzeyden ayrıldı (${(car.y - f.y).toFixed(2)} m)` });
    if (car.wallHit > 0.39 && !car._wallCounted) { car._wallCounted = true; wallHits++; issues.push({ sev: 'uyarı', code: 'DUVAR', s: Math.round(car.s), msg: `Duvar teması (${car.lastImpact.toFixed(1)} m/s) mod=${plan[lap % plan.length]} @ ${Math.round(car.s)} m` }); }
    if (car.wallHit < 0.2) car._wallCounted = false;
    if (opts.debug) { (sim_ring ||= []).push(`${t.toFixed(1)} s=${car.s.toFixed(0)} u=${car.u.toFixed(1)} d=${car.d.toFixed(1)} yaw=${car.yaw.toFixed(2)} thr=${inp.throttle?.toFixed(2)} brk=${inp.brake?.toFixed(2)} st=${inp.steer?.toFixed(2)} rev=${!!inp.reverse} rec=${ai.recover || '-'} wall=${car.wallHit.toFixed(2)} eL=${track.edgeL[car.ti].toFixed(1)} eR=${track.edgeR[car.ti].toFixed(1)}`); if (sim_ring.length > 1200) sim_ring.shift(); }
    if (car.u < 1) { stuck += dt; if (stuck > 8 && ai.pitPhase !== 'stop') { issues.push({ sev: 'hata', code: 'TAKILMA', s: Math.round(car.s), msg: `Araç takıldı @ ${Math.round(car.s)} m` }); if (opts.debug) console.log(sim_ring.filter((_, k) => k % 30 === 0).join('\n')); break; } } else stuck = 0;
    // tur
    if (lastS > track.L - 60 && car.s < 60) {
      lap++;
      lapTimes.push(lapTime); lapTime = 0;
      if (lap < laps) setMode();
    }
    lastS = car.s;
    if (issues.length > 200) break;
  }
  if (lap < laps) issues.push({ sev: 'hata', code: 'TAMAMLANAMADI', s: Math.round(car.s), msg: `Yalnızca ${lap}/${laps} tur tamamlandı` });
  if (plan.includes('pit') && laps > plan.indexOf('pit') && !(pitEntered && pitExited)) issues.push({ sev: 'hata', code: 'PIT_TEST', s: 0, msg: `Pit giriş/çıkış testi başarısız (giriş=${pitEntered}, çıkış=${pitExited})` });
  return { lapTimes, issues, wallHits, maxVA };
}

export function validateTrack(track, opts = {}) {
  const g = validateGeometry(track);
  const sim = opts.skipSim ? { lapTimes: [], issues: [], wallHits: 0 } : simulateLaps(track, opts);
  const all = g.issues.concat(sim.issues);
  const errors = all.filter(i => i.sev === 'hata').length;
  return { id: track.id, name: track.name, length: Math.round(track.L), repairs: track.repairs, geometry: g.stats, lapTimes: sim.lapTimes, issues: all, errors, warnings: all.length - errors, passed: errors === 0 };
}
