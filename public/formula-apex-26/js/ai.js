// Formula Apex 26 — Yapay zekâ sürücü
// AI, oyuncuyla aynı fizik modelini kullanır; sadece girdi üretir.
// Hedef: yarış çizgisi + hız profili; sollama, savunma, kaçınma, pit, mavi bayrak.

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const G = 9.81;

// Pist ve araç tipine göre hız profili (ileri/geri geçiş)
export function buildSpeedProfile(track, opts = {}) {
  const N = track.N, ds = track.ds;
  const mu = (opts.mu ?? 1.9) * (opts.gripFactor ?? 1);
  const m = opts.mass ?? 830;
  const cl = 0.6 * (opts.ClA ?? 4.0);
  const cd = 0.6 * (opts.CdA ?? 1.0);
  const vTop = opts.vTop ?? 95;
  const lineK = opts.useCenter ? track.kappa : track.lineK;
  const v = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const k = Math.max(Math.abs(lineK[i]), 1e-5);
    const den = k - mu * cl / m;
    let vi = den <= 0 ? vTop : Math.sqrt(mu * G / den);
    v[i] = Math.min(vi, vTop);
  }
  // geri geçiş: frenleme
  for (let pass = 0; pass < 2; pass++) {
    for (let c = 2 * N; c >= 0; c--) {
      const i = c % N, j = (i + 1) % N;
      const vj = v[j];
      const aBrake = (mu * 0.92 * (G + cl * vj * vj / m) + cd * vj * vj / m) * (opts.brakeFactor ?? 0.9);
      const lim = Math.sqrt(vj * vj + 2 * aBrake * ds);
      if (v[i] > lim) v[i] = lim;
    }
    // ileri geçiş: hızlanma
    for (let c = 0; c <= 2 * N; c++) {
      const i = c % N, j = (i + 1) % N;
      const vi = Math.max(v[i], 3);
      const P = opts.power ?? 650e3;
      const aAcc = Math.min(P / (m * vi), mu * G * 0.75 + cl * vi * vi / m * 0.6) - cd * vi * vi / m;
      const lim = Math.sqrt(vi * vi + 2 * Math.max(0.5, aAcc) * ds);
      if (v[j] > lim) v[j] = lim;
    }
  }
  return v;
}

export class AIDriver {
  constructor(car, driver, track, opts = {}) {
    this.car = car; this.driver = driver; this.track = track;
    const sk = driver?.skills || { race: 0.9, quali: 0.9, consistency: 0.9, aggression: 0.7, defence: 0.8, overtaking: 0.8, tyres: 0.85, wet: 0.85, reaction: 0.88, risk: 0.5, experience: 0.8 };
    this.sk = sk;
    this.difficulty = opts.difficulty ?? 85;
    this.profile = opts.profile; // paylaşılan hız profili
    this.laneTarget = 0; this.laneOffset = 0; // yarış çizgisine göre ek yanal ofset
    this.lineMode = opts.lineMode || 'racing'; // racing | center | left | right
    this.mistakeTimer = 0; this.mistake = null;
    this.overtakeSide = 0; this.overtakeTimer = 0;
    this.defendTimer = 0;
    this.blue = false;
    this.pitPlan = null; // {compound}
    this.pitPhase = null; // 'entry' | 'lane' | 'stop' | 'exit'
    this.stopTarget = null;
    this.prevErr = 0;
    this.sc = null; // güvenlik aracı hedefi
    this.speedCap = Infinity;
    this.rng = opts.rng || Math.random;
    this.profileTimer = 0;
    this.ownProfile = !opts.profile;
    this.recompute();
  }

  // Aracın anlık tutuşuna göre hız profili (lastik sıcaklığı, aşınma, ıslaklık)
  updateProfile(force) {
    const car = this.car;
    let g = 0; for (let k = 0; k < 4; k++) g += car.tyreGrip(k); g /= 4;
    if (!force && this._lastGrip && Math.abs(g - this._lastGrip) < 0.015) return;
    this._lastGrip = g;
    this.profile = buildSpeedProfile(this.track, { mu: 1.86 * 0.88 * g * (car.mode === 'arcade' ? 1.12 : 1), ClA: car.ClA_corner * (1 - 0.2 * car.damage.floor), mass: car.mass, useCenter: this.lineMode !== 'racing' });
  }

  recompute() {
    // Zorluk 0-110: 110 en hızlı. Sürücü becerisi ve takım performansı ölçekler.
    const d = clamp(this.difficulty, 0, 110);
    const base = 0.84 + 0.00148 * d; // 0 -> 0.84, 110 -> ~1.003
    const skill = (this.sk.race - 0.88) * 0.05;
    const car = ((this.car.perf.power + this.car.perf.aero) / 2 - 0.95) * 0.35;
    const wetSkill = this.car.wet > 0.2 ? (this.sk.wet - 0.86) * 0.06 * this.car.wet : 0;
    this.pace = clamp(base + skill + car + wetSkill, 0.6, 1.02);
  }

  wrapDs(a, b) { // b - a (pist üzerinde, en kısa)
    const L = this.track.L;
    let d = b - a;
    if (d > L / 2) d -= L; if (d < -L / 2) d += L;
    return d;
  }

  computeInput(dt, ctx) {
    const car = this.car, track = this.track;
    if (car.retired) return { throttle: 0, brake: 1, steer: 0 };
    const u = Math.max(car.u, 0);
    const s = car.s;
    const N = track.N;
    // ---- Yanal hedef ----
    const look = 5 + u * 0.24;
    const sL = track.wrapS(s + look);
    const iL = track.idx(sL);
    let latBase;
    if (this.lineMode === 'center') latBase = 0;
    else if (this.lineMode === 'left') latBase = -(track.halfW[iL] - 1.3);
    else if (this.lineMode === 'right') latBase = (track.halfW[iL] - 1.3);
    else latBase = track.lineOff[iL];

    // trafik: sollama/savunma/kaçınma
    let speedLimit = Infinity;
    const others = ctx?.cars || [];
    let ahead = null, aheadGap = Infinity, behind = null, behindGap = Infinity;
    for (const o of others) {
      if (o.car === car || o.car.retired || o.inPit) continue;
      const g = this.wrapDs(s, o.car.s);
      if (g > 0 && g < 60 && g < aheadGap && Math.abs(o.car.d - car.d) < 3.0 + g * 0.02) { ahead = o; aheadGap = g; }
      if (g < 0 && -g < 30 && -g < behindGap) { behind = o; behindGap = -g; }
    }
    this.overtakeTimer -= dt; this.defendTimer -= dt;
    if (ahead && !this.pitPhase) {
      const closing = u - ahead.car.u;
      const ttc = closing > 0.1 ? aheadGap / closing : Infinity;
      const iHere = track.idx(s);
      const hw = track.halfW[iHere];
      if (ctx?.noOvertake) {
        // güvenlik aracı / sarı bayrak: geçme yok, mesafe koru
        speedLimit = Math.min(speedLimit, ahead.car.u + (aheadGap - 18) * 0.4);
      } else if (ttc < 2.5 || aheadGap < 14) {
        if (this.overtakeTimer <= 0) {
          // sollama tarafı: öndeki aracın daha az kapattığı taraf
          const side = ahead.car.d > car.d ? -1 : 1;
          const room = side > 0 ? hw - ahead.car.d : hw + ahead.car.d;
          if (room > 3.2 && this.rng() < 0.4 + this.sk.overtaking * 0.6) { this.overtakeSide = side; this.overtakeTimer = 2.5; }
          else this.overtakeSide = 0;
        }
        if (this.overtakeSide === 0 || Math.abs(car.d - ahead.car.d) < 2.2) {
          // geçemiyorsa çarpmamak için yavaşla
          const safe = ahead.car.u + (aheadGap - 9) * 0.6;
          speedLimit = Math.min(speedLimit, safe);
        }
      }
    } else if (this.overtakeTimer <= 0) this.overtakeSide = 0;
    // Takip mesafesi: aynı şeritteki öndeki araca kinematik güvenli hız (fren mesafesi + 6 m boşluk)
    let trafficLimited = false;
    if (ahead && !this.pitPhase && Math.abs(ahead.car.d - car.d) < 2.35) {
      const va = Math.max(0, ahead.car.u);
      const decel = 8 + 5 * (1 - car.wet);
      // merkezler arası mesafe; araç boyu 5,6 m. Yakın takipte öndekinin hızına göre oransal.
      const g0 = 7 + 0.18 * u; // zaman aralığı ile büyüyen güvenli mesafe
      const vl = aheadGap > g0 ? Math.sqrt(va * va + 2 * decel * (aheadGap - g0)) : va * clamp((aheadGap - 6) / (g0 - 6), 0, 1);
      if (vl < speedLimit) { speedLimit = vl; trafficLimited = true; }
    }
    let lat = latBase;
    if (this.overtakeSide !== 0 && ahead && Math.abs(track.kappa[iL]) < 1 / 45) {
      const iHere = track.idx(sL);
      lat = clamp(ahead.car.d + this.overtakeSide * 3.1, -track.halfW[iHere] + 1.2, track.halfW[iHere] - 1.2);
    }
    // Yan yana araç: yanal mesafeyi koru; yer yoksa geride olan yol verir
    if (!this.pitPhase) {
      let nb = null, nbD = Infinity, nbG = 0;
      for (const o of others) {
        if (o.car === car || o.car.retired || o.inPit) continue;
        const g = this.wrapDs(s, o.car.s);
        const dd = Math.abs(o.car.d - car.d);
        if (Math.abs(g) < 7.5 && dd < 4.2 && dd < nbD) { nb = o; nbD = dd; nbG = g; }
      }
      if (nb) {
        const iHere = track.idx(s), hwH = track.halfW[iHere];
        const dir = car.d >= nb.car.d ? 1 : -1;
        const want = nb.car.d + dir * 3.1;
        // dar virajda (firkete vb.) çizgiden sapmak aracı duvara gönderir: sırayla geç
        const tight = Math.abs(track.kappa[iL]) > 1 / 45 || Math.abs(track.kappa[iHere]) > 1 / 45;
        const fits = !tight && Math.abs(want) <= hwH - 1.0;
        if (fits) lat = dir > 0 ? Math.max(lat, want) : Math.min(lat, want);
        // yalnız geride olan (eşitlikte kimliğe göre biri) yol verir: karşılıklı yol verip kilitlenme olmaz
        const iYield = nbG > 0.6 || (nbG > -0.6 && (this.driver?.id || '') < (nb.entry?.id || ''));
        if ((!fits || nbD < 2.6) && iYield) { speedLimit = Math.min(speedLimit, Math.max(0, nb.car.u - 1.5)); trafficLimited = true; }
      }
    }
    // savunma: arkadaki çok yakın ve fren bölgesine yaklaşıyorsak içeri kapan
    if (behind && behindGap < 12 && !ahead && this.defendTimer <= 0 && this.rng() < this.sk.defence * 0.02) this.defendTimer = 2.0;
    if (this.defendTimer > 0 && behind) {
      const kAhead = track.kappa[track.idx(s + 120)];
      const inside = kAhead > 0 ? -1 : 1; // sola dönüşte iç taraf sol
      lat = inside * (track.halfW[iL] - 2.2);
    }
    // mavi bayrak: kenara çekil
    if (this.blue) lat = car.d > 0 ? track.halfW[iL] - 1.3 : -(track.halfW[iL] - 1.3);
    // ---- Pit yolu ----
    let pitSpeed = Infinity;
    if (this.pitPhase) {
      const pit = track.pit;
      const rel = this.wrapDs(pit.sIn, s); // pit girişine göre konum (negatif: henüz gelmedi)
      const laneLen = (track.L - pit.sIn) + pit.sOut;
      const inRegion = rel >= -5 && rel <= laneLen + 5;
      if (this.pitPhase === 'entry') {
        const toFull = pit.blend - rel;
        if (rel > -400 && rel < pit.blend) pitSpeed = Math.sqrt(pit.speedLimit ** 2 + 2 * 9 * Math.max(0, toFull - 45));
      }
      if (inRegion && (this.pitPhase !== 'entry' || rel < pit.blend)) {
        const off = track.pitOffset[iL];
        lat = pit.side * off;
        const iH = track.idx(s);
        if (track.pitOffset[iH] > track.halfW[iH] + 1) {
          if (this.pitPhase === 'entry') this.pitPhase = 'lane';
          pitSpeed = Math.min(pitSpeed, pit.speedLimit - 0.4);
          car.pitLimiter = true;
        } else if (this.pitPhase !== 'entry') pitSpeed = Math.min(pitSpeed, pit.speedLimit - 0.4);
      }
      if (this.stopTarget != null && this.pitPhase === 'lane') {
        const g = this.wrapDs(s, this.stopTarget);
        if (g > -3 && g < 60) pitSpeed = Math.min(pitSpeed, g < 2.5 ? 0 : Math.sqrt(Math.max(0, 2 * 7 * (g - 1.5))));
      }
    }
    // Hedef yanal ofsete yumuşak geçiş (yalnız yarış çizgisinden sapma kısmı yumuşatılır)
    const extraT = lat - latBase;
    this.laneOffset += clamp(extraT - this.laneOffset, -5 * dt, 5 * dt);
    let latFinal = latBase + this.laneOffset;
    if (this.pitPhase && track.pitOffset[iL] > 0) latFinal = lat;
    const hwL = track.halfW[iL];
    if (!this.pitPhase) latFinal = clamp(latFinal, -hwL + 1.1, hwL - 1.1);
    const tgt = track.frameAt(sL, latFinal, this._f || (this._f = {}));
    // Pure pursuit
    const cy = Math.cos(car.yaw), sy = Math.sin(car.yaw);
    const dx = tgt.x - car.x, dz = tgt.z - car.z;
    const lx = dx * cy + dz * sy, ly = -dx * sy + dz * cy;
    const Ld = Math.max(4, Math.hypot(lx, ly));
    const alpha = Math.atan2(ly, Math.max(lx, 0.5));
    let steerAngle = Math.atan(2 * car.wb * Math.sin(alpha) / Ld);
    steerAngle -= car.r * 0.02; // yaw sönümleme
    // kayma düzeltmesi (karşı direksiyon)
    const beta = Math.atan2(car.v, Math.max(u, 2));
    steerAngle += beta * 0.6;
    let steer = clamp(steerAngle / 0.36, -1, 1);

    // ---- Hız hedefi ----
    const iNow = track.idx(s);
    this.profileTimer -= dt;
    if (this.profileTimer <= 0) { this.profileTimer = 3 + this.rng() * 2; this.updateProfile(false); }
    const prof = this.profile;
    const ahead1 = prof[track.idx(s + u * 0.2 + 2)];
    let vt = ahead1 * this.pace;
    // köşe sonrası kenara göre: yarış çizgisinden uzaksa yavaşla
    const lineErr = Math.abs(car.d - track.lineOff[iNow]);
    if (this.lineMode === 'racing' && !this.overtakeSide) vt *= 1 - clamp((lineErr - 2.5) * 0.01, 0, 0.06);
    else vt *= 0.97;
    // hedef çizgiden dışarı kayıyorsa (understeer) yavaşla
    const tgtErr = Math.abs(car.d - latFinal);
    vt *= 1 - clamp((tgtErr - 2.0) * 0.04, 0, 0.3);
    this.dbg = { prof: vt, speedLimit, ahead: ahead?.entry?.id, aheadGap, trafficLimited };
    vt = Math.min(vt, speedLimit, pitSpeed, this.speedCap);
    // hata (tutarlılığa bağlı)
    this.mistakeTimer -= dt;
    if (this.mistakeTimer <= 0 && !this.mistake) {
      const p = (1 - this.sk.consistency) * 0.004 * (1.15 - this.difficulty / 110) * (1 + car.wet * 2);
      if (this.rng() < p) { this.mistake = this.rng() < 0.5 ? 'late' : 'wide'; this.mistakeTimer = 1.2; }
    } else if (this.mistake && this.mistakeTimer <= 0) { this.mistake = null; this.mistakeTimer = 3; }
    if (this.mistake === 'late') vt *= 1.06;
    if (this.mistake === 'wide') steer *= 0.85;
    // ıslak zeminde güvenli sürüş
    if (car.wet > 0.05) vt *= 1 - car.wet * (0.12 + (1 - this.sk.wet) * 0.2) * (car.compound === 'S' || car.compound === 'M' || car.compound === 'H' ? 1.6 : 0.6);
    // hasar
    vt *= 1 - car.damage.frontWing * 0.05 - car.damage.floor * 0.05;
    let throttle = 0, brake = 0;
    const err = vt - u;
    if (err > 0) throttle = clamp(err * 0.6 + 0.5, 0, 1);
    else if (err > -1.2) throttle = clamp(0.3 + err * 0.25, 0, 1);
    else brake = clamp(-err * (trafficLimited ? 0.35 : 0.14), 0, 1);
    // sürtünme çemberi: virajın içindeyken frenlemeyi yanal ivmeye göre sınırla
    const ayCap = 1.75 * (9.81 + 0.6 * car.ClA_corner * u * u / car.mass);
    const latUse = clamp(Math.abs(car.ay) / ayCap, 0, 1);
    brake *= Math.sqrt(Math.max(0.12, 1 - latUse * latUse));
    // patinaj/kayma koruması
    if (car.slip[2] > 0.5 || car.slip[3] > 0.5) throttle *= 0.6;
    if (Math.abs(beta) > 0.1) { throttle *= 0.5; }
    if (Math.abs(beta) > 0.25) { throttle = 0; brake = Math.min(brake, 0.1); }
    if (this.pitPhase === 'stop' || pitSpeed === 0) { throttle = 0; brake = 1; }
    // ---- Kurtarma: ters dönme / takılma (ışınlanma yok, sadece sürüş) ----
    {
      const fr = track.frameAt(s, 0, this._fr || (this._fr = {}));
      let yawErr = Math.atan2(fr.tz, fr.tx) - car.yaw;
      yawErr = Math.atan2(Math.sin(yawErr), Math.cos(yawErr)); // + ise sağa dönmeli
      const slow = Math.abs(car.u) < 1.5 && this.pitPhase !== 'stop' && !ctx?.holdStart;
      this.stuckT = slow ? (this.stuckT || 0) + dt : 0;
      if (!this.recover && (Math.abs(yawErr) > 1.3 || this.stuckT > 1.5)) { this.recover = 'stop'; this.recoverT = 0; }
      if (this.recover) {
        this.recoverT += dt;
        if (this.recover === 'stop') {
          if (Math.abs(car.u) < 0.8) this.recover = 'turn';
          return { throttle: 0, brake: 1, steer: 0, analog: true };
        }
        if (this.recover === 'turn') {
          if (Math.abs(car.u) > 1.2) this.lastMoveT = this.recoverT;
          const noProgress = this.recoverT - (this.lastMoveT || 0) > 1.5;
          if (car.wallHit > 0 || (car.touchingWall > 0 && noProgress) || noProgress || this.recoverT > 9) { this.recover = 'back'; this.backT = 1.4; this.lastMoveT = this.recoverT; }
          if (Math.abs(yawErr) < 0.35 && car.u > 2.5) { this.recover = null; this.stuckT = 0; }
          // yön zaten doğruysa duvardan uzaklaş (pist merkezine doğru)
          const away = Math.abs(yawErr) < 0.5 ? -Math.sign(car.d) * 0.7 + yawErr : Math.sign(yawErr);
          return { throttle: car.u < 7 ? 0.35 : 0, brake: 0, steer: clamp(away, -1, 1), analog: true };
        }
        if (this.recover === 'back') {
          this.backT -= dt;
          if (this.backT <= 0) { this.recover = 'turn'; this.recoverT = 0; this.lastMoveT = 0; }
          const rs = Math.abs(yawErr) < 0.5 ? Math.sign(car.d) : -(Math.sign(yawErr) || 1);
          return { throttle: 0, brake: 0, reverse: true, steer: rs, analog: true };
        }
      }
    }
    // Aktif aero ve enerji
    const straightMode = !brake && throttle > 0.9;
    const boost = (this.overtakeSide !== 0 && aheadGap < 30) || (ctx?.qualifying && throttle > 0.95 && car.battery > 1.5e6);
    return { throttle, brake, steer, straightMode, boost, analog: true };
  }
}
