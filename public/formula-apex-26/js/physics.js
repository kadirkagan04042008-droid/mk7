// Formula Apex 26 — Araç fiziği (sabit zaman adımı, render'dan bağımsız)
// 4 tekerlek, Pacejka benzeri lastik modeli, sürtünme elipsi, aerodinamik,
// ağırlık transferi, lastik sıcaklığı/aşınması, fren sıcaklığı, yakıt,
// 2026 enerji sistemi (MGU-K 350 kW, hız ile azalan dağıtım), aktif aero, hasar.

import { SURFACE } from './track.js';

export const PHYS_DT = 1 / 120;
const G = 9.81;
const RHO_HALF = 0.6; // 0.5 * hava yoğunluğu
export const MAX_STEER = 0.36;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const COMPOUNDS = {
  S: { name: 'Yumuşak', color: '#ff2a2a', grip: 1.0, wear: 1.6, tMin: 88, tMax: 108, wet: 0 },
  M: { name: 'Orta', color: '#ffd400', grip: 0.975, wear: 1.0, tMin: 93, tMax: 115, wet: 0 },
  H: { name: 'Sert', color: '#f2f2f2', grip: 0.95, wear: 0.62, tMin: 100, tMax: 125, wet: 0 },
  I: { name: 'Ara', color: '#2fcf4f', grip: 0.83, wear: 0.9, tMin: 60, tMax: 90, wet: 1 },
  W: { name: 'Islak', color: '#2f7dff', grip: 0.76, wear: 0.8, tMin: 45, tMax: 75, wet: 2 },
};

// Islaklığa göre lastik tutuş çarpanı
export function wetGrip(comp, wet) {
  const c = COMPOUNDS[comp];
  if (c.wet === 0) return 1 - 0.58 * Math.pow(wet, 0.8);
  if (c.wet === 1) { // ara lastik: 0.25–0.65 ıslaklıkta en iyi
    const dry = wet < 0.25 ? 1 - (0.25 - wet) * 0.6 * 4 * 0.25 : 1;
    const soak = wet > 0.65 ? 1 - (wet - 0.65) * 0.9 : 1;
    return 0.9 * dry * soak + 0.1;
  }
  // tam ıslak
  const dry = wet < 0.6 ? 1 - (0.6 - wet) * 0.5 : 1;
  return dry;
}

// Vites ve motor
const GEAR_TOP_KPH = [92, 132, 168, 203, 238, 274, 312, 352];
const REV_LIMIT = 15000;
function icePowerCurve(rpm) {
  const x = rpm / REV_LIMIT;
  if (x < 0.4) return 0.45 + x * 0.5;
  if (x < 0.75) return 0.65 + (x - 0.4) / 0.35 * 0.35;
  if (x < 0.9) return 1.0;
  return 1.0 - (x - 0.9) * 0.8;
}

export function defaultSetup() {
  return { brakeBias: 0.56, diff: 0.5, deploy: 'balanced', frontWing: 0.5, rearWing: 0.5 };
}

export class CarPhysics {
  constructor(track, opts = {}) {
    this.track = track;
    this.perf = opts.perf || { power: 1, aero: 1, reliability: 1, pitCrew: 1 };
    this.mode = opts.mode || 'sim'; // arcade | sim | pro
    this.assists = Object.assign({ abs: true, tc: true, steer: true, autoGear: true, stability: false }, opts.assists || {});
    this.setup = Object.assign(defaultSetup(), opts.setup || {});
    // Kütle ve geometri (2026: dingil mesafesi 3.4 m, min. ağırlık ~768 kg)
    this.massDry = 768;
    this.fuel = opts.fuel ?? 70;
    this.wb = 3.4; this.a = 1.84; this.b = this.wb - this.a; this.tw = 1.6; this.hcg = 0.28;
    this.Iz = 1200;
    // Aero
    this.ClA_corner = 4.6 * (0.92 + 0.08 * this.perf.aero / 0.95);
    this.CdA_corner = 1.0;
    this.ClA_straight = 2.6;
    this.CdA_straight = 0.6;
    this.aeroBalance = 0.425 + 0.04 * (this.setup.frontWing - 0.5);
    // Durum
    this.x = 0; this.z = 0; this.y = 0; this.yaw = 0;
    this.u = 0; this.v = 0; this.r = 0;
    this.ax = 0; this.ay = 0;
    this.s = 0; this.d = 0; this.ti = -1; this.lapS = 0;
    this.gear = 1; this.rpm = 4000; this.shiftTimer = 0;
    this.throttle = 0; this.brake = 0; this.steer = 0; this.steerAngle = 0;
    this.aeroMode = 'corner'; this.aeroBlend = 0; // 0 viraj, 1 düz
    this.straightRequested = false;
    // Enerji (J)
    this.batteryMax = 4.0e6; this.battery = 0.6 * this.batteryMax;
    this.overtakeMode = false; this.overtakeEnergy = 0; this.boost = false;
    this.harvestLap = 0; this.deployLap = 0;
    this.kPower = 0; this.icePower = 0;
    // Lastikler: FL FR RL RR
    this.compound = opts.compound || 'M';
    this.tyreTemp = [70, 70, 70, 70];
    this.tyreWear = [0, 0, 0, 0];
    this.tyreLaps = 0;
    this.wearScale = opts.wearScale || 1;
    this.brakeTemp = [400, 400, 400, 400];
    this.wheelSpin = [0, 0, 0, 0]; // görsel tekerlek dönüşü (rad)
    this.slip = [0, 0, 0, 0]; // kayma göstergesi 0..1
    this.locked = [false, false, false, false];
    this.spinning = false;
    this.load = [0, 0, 0, 0];
    this.surf = ['asphalt', 'asphalt', 'asphalt', 'asphalt'];
    // Hasar
    this.damage = { frontWing: 0, rearWing: 0, floor: 0, suspL: 0, suspR: 0, puncture: [false, false, false, false], engine: 0 };
    this.retired = false;
    this.wet = 0; this.trackTemp = 32; this.airTemp = 24; this.rubber = 0;
    this.gripScale = 1;
    // Rüzgâr/dirty air (yarış katmanı ayarlar)
    this.slipstream = 0; this.dirtyAir = 0;
    this.pitLimiter = false; this.inPitLane = false;
    this.wallHit = 0; this.lastImpact = 0;
    this.offTrack = false; this.wheelsOff = 0;
    this.distance = 0;
    this.vy = 0; this.pitch = 0; this.roll = 0; this.heave = 0;
    this.frozen = false;
  }

  get mass() { return this.massDry + this.fuel; }
  get speed() { return Math.hypot(this.u, this.v); }
  get kph() { return this.u * 3.6; }

  placeAt(s, d, yawOffset = 0) {
    const f = this.track.frameAt(s, d);
    this.x = f.x; this.z = f.z; this.y = f.y;
    this.yaw = Math.atan2(f.tz, f.tx) + yawOffset;
    this.u = 0; this.v = 0; this.r = 0;
    this.s = f.s; this.d = d; this.ti = f.i; this.lapS = f.s;
  }

  setPose(s, d, speed) {
    this.placeAt(s, d);
    this.u = speed;
  }

  speedFactorK(kphV) {
    // MGU-K gücü 290 km/s üstünde azalır, 355 km/s'te sıfır. Overtake Mode 337'ye kadar tam güç.
    const full = this.overtakeMode ? 337 : 290;
    if (kphV <= full) return 1;
    return clamp((355 - kphV) / (355 - full), 0, 1);
  }

  gearFromSpeed() {
    const kph = this.u * 3.6;
    return clamp(kph / GEAR_TOP_KPH[this.gear - 1] * REV_LIMIT, 3800, REV_LIMIT + 200);
  }

  shift(dir) {
    if (this.shiftTimer > 0) return;
    const g = clamp(this.gear + dir, 1, 8);
    if (g !== this.gear) { this.gear = g; this.shiftTimer = 0.05; }
  }

  tyreGrip(k) {
    const c = COMPOUNDS[this.compound];
    const T = this.tyreTemp[k];
    let gt = 1;
    if (T < c.tMin) gt = 1 - Math.min(0.28, (c.tMin - T) * 0.0045);
    else if (T > c.tMax) gt = 1 - Math.min(0.3, (T - c.tMax) * 0.008);
    const w = this.tyreWear[k];
    const gw = 1 - 0.1 * w - 0.55 * Math.max(0, w - 0.72) ** 1.5;
    const wetG = wetGrip(this.compound, this.wet);
    let g = c.grip * gt * gw * wetG;
    if (this.damage.puncture[k]) g *= 0.25;
    return g;
  }

  step(dt, input) {
    if (this.frozen) { this.u = 0; this.v = 0; this.r = 0; return; }
    const track = this.track;
    const m = this.mass;
    const arcade = this.mode === 'arcade';
    const pro = this.mode === 'pro';
    if (this.retired) { input = { throttle: 0, brake: 1, steer: 0 }; }

    // ---- Girdiler ----
    let thr = clamp(input.throttle || 0, 0, 1);
    let brk = clamp(input.brake || 0, 0, 1);
    let st = clamp(input.steer || 0, -1, 1);
    if (this.shiftTimer > 0) this.shiftTimer -= dt;
    if (input.shiftUp) this.shift(1);
    if (input.shiftDown) this.shift(-1);
    this.boost = !!input.boost && this.battery > 0.05e6;
    this.straightRequested = !!input.straightMode;

    // Direksiyon: hız duyarlı maksimum açı (yardım açıkken)
    const u = this.u;
    // Tekerlek maksimum açısı ~0.36 rad (Monako Loews firketesi için yeterli)
    let maxSteer = MAX_STEER;
    if (!input.analog) {
      if (this.assists.steer || arcade) maxSteer = MAX_STEER / (1 + Math.max(0, u - 14) / 26);
      else if (!pro) maxSteer = MAX_STEER / (1 + Math.max(0, u - 16) / 50);
    }
    const target = st * maxSteer;
    const rate = input.analog ? 6 : (this.assists.steer ? 2.2 : 3.2);
    this.steerAngle += clamp(target - this.steerAngle, -rate * dt, rate * dt);
    this.steer = this.steerAngle / MAX_STEER;
    const delta = this.steerAngle;

    // ---- Pist konumu ----
    const loc = track.locate(this.x, this.z, this.ti, this._loc || (this._loc = {}));
    this.ti = loc.i; this.s = loc.s; this.d = loc.d;
    const grade = loc.grade;
    const bank = loc.bank;
    // Dikey eğrilik (tümsek/çukur): yük değişimi
    const N = track.N, i = loc.i;
    const yA = track.y[(i - 4 + N) % N], yB = track.y[i], yC = track.y[(i + 4) % N];
    const kv = (yA - 2 * yB + yC) / ((4 * track.ds) ** 2);

    // ---- Aero ----
    const inZone = track.inZone(this.s, track.aeroZones);
    const wantStraight = inZone && this.straightRequested && brk < 0.05 && !this.inPitLane;
    this.aeroMode = wantStraight ? 'straight' : 'corner';
    this.aeroBlend += clamp((wantStraight ? 1 : 0) - this.aeroBlend, -dt / 0.4, dt / 0.25);
    const ab = this.aeroBlend;
    let ClA = this.ClA_corner * (1 - ab) + this.ClA_straight * ab;
    let CdA = this.CdA_corner * (1 - ab) + this.CdA_straight * ab;
    const dmg = this.damage;
    ClA *= (1 - 0.22 * dmg.floor) * (1 - 0.1 * dmg.rearWing);
    ClA *= (1 - 0.12 * this.dirtyAir);
    CdA *= (1 - 0.28 * this.slipstream);
    CdA *= 1 + 0.08 * dmg.frontWing;
    const v2 = u * u;
    const downforce = RHO_HALF * ClA * v2;
    const drag = RHO_HALF * CdA * v2 * Math.sign(u);
    let frontAeroShare = this.aeroBalance * (1 - 0.4 * dmg.frontWing);
    const dfF = downforce * frontAeroShare, dfR = downforce * (1 - frontAeroShare);

    // ---- Dikey yükler ----
    const weight = m * G * Math.cos(Math.atan(grade)) * Math.max(0.2, 1 - v2 * kv / G);
    const hcg = this.hcg, wb = this.wb, tw = this.tw;
    const staticF = weight * this.b / wb, staticR = weight * this.a / wb;
    const dLong = m * this.ax * hcg / wb;
    const FzF = staticF + dfF - dLong, FzR = staticR + dfR + dLong;
    const latT = m * this.ay * hcg / tw;
    const latF = latT * 0.56, latR = latT * 0.44;
    // ay > 0 (sağa dönüş, kuvvet sağa) -> yük dış tarafa, yani sol tekerleklere aktarılır
    const Fz = [FzF / 2 + latF, FzF / 2 - latF, FzR / 2 + latR, FzR / 2 - latR].map(f => Math.max(60, f));
    this.load = Fz;

    // ---- Güç ünitesi ----
    if (this.assists.autoGear || arcade) {
      const rpmNow = this.gearFromSpeed();
      if (rpmNow > 12600 && this.gear < 8) this.shift(1);
      else if (this.gear > 1 && u * 3.6 < GEAR_TOP_KPH[this.gear - 2] * 0.62) this.shift(-1);
    } else {
      // manuel: yine de durma noktasında motoru boğma
      if (u < 3 && this.gear > 2) this.gear = 2;
    }
    this.rpm = this.gearFromSpeed();
    const overRev = this.rpm > REV_LIMIT;
    if (this.inPitLane && this.pitLimiter) {
      const lim = track.pit.speedLimit;
      if (u > lim - 0.3) thr = Math.min(thr, clamp((lim - u) * 0.6, 0, 1));
    }
    let ice = 400e3 * (0.93 + 0.07 * this.perf.power / 0.97) * icePowerCurve(this.rpm) * (1 - 0.3 * dmg.engine);
    if (this.shiftTimer > 0 || overRev) ice *= 0.15;
    // MGU-K dağıtımı
    const kph = u * 3.6;
    const modeFrac = { balanced: 0.78, attack: 1.0, harvest: 0.4 }[this.setup.deploy] ?? 0.78;
    // Enerji yönetimi: şarj durumu düşükse dağıtımı azalt (aracın enerji yazılımı)
    const soc = this.battery / this.batteryMax;
    const socFactor = this.boost ? (soc > 0.03 ? 1 : 0) : clamp((soc - 0.1) / 0.3, 0, 1);
    let kFrac = (this.boost ? 1.0 : modeFrac) * socFactor;
    let kPow = 350e3 * kFrac * this.speedFactorK(kph) * thr;
    if (this.battery <= 0) kPow = 0;
    // fren basılıyken (ör. gridde) ya da araç dururken elektrik gücü verilmez
    if (brk > 0.3 || Math.abs(u) < 0.5) kPow = 0;
    let harvest = 0;
    if (thr < 0.05) {
      // Fren/kalkış sırasında geri kazanım (MGU-K 350 kW sınırı)
      harvest = Math.min(350e3, (brk * 350e3 + 25e3) * clamp(u / 20, 0, 1));
    } else if ((this.setup.deploy === 'harvest' || soc < 0.3) && kph > 250 && thr > 0.95) {
      harvest = this.setup.deploy === 'harvest' ? 120e3 : 70e3; // "super clipping": düzlük sonunda şarj
    }
    // Pit yolunda enerji kullanılmaz
    if (this.inPitLane) { kPow = 0; harvest = 0; }
    const iceOut = ice * thr;
    const powerWheel = (iceOut + kPow) * 0.96;
    let Fdrive = powerWheel / Math.max(u, 4);
    Fdrive = Math.min(Fdrive, 14000);
    if (overRev) Fdrive *= 0.2;
    // Motor freni
    const engBrake = thr < 0.05 ? (150 + 3 * u) : 0;
    this.icePower = iceOut; this.kPower = kPow - harvest;
    // Batarya
    let dE = (harvest * 0.85 - kPow) * dt;
    if (this.overtakeMode && kPow > 0) { // overtake mode ek enerjisi önce harcanır
      const use = Math.min(this.overtakeEnergy, kPow * dt * 0.5);
      this.overtakeEnergy -= use; dE += use;
      if (this.overtakeEnergy <= 0) this.overtakeMode = false;
    }
    this.battery = clamp(this.battery + dE, 0, this.batteryMax);
    if (harvest > 0) this.harvestLap += harvest * dt; else this.deployLap += kPow * dt;
    // Yakıt (kg): güçle orantılı
    this.fuel = Math.max(0, this.fuel - iceOut * dt * 2.35e-8 * (this.fuelScale || 1));
    if (this.fuel <= 0) Fdrive = 0;

    // ---- Frenler ----
    let brakeBias = this.setup.brakeBias;
    const brakeMax = 24000;
    let Fb = brk * brakeMax;
    const bt = this.brakeTemp;
    const brakeEff = k => { const T = bt[k]; if (T < 250) return 0.8 + T / 250 * 0.2; if (T > 1050) return Math.max(0.6, 1 - (T - 1050) * 0.002); return 1; };
    // Geri kazanım arka akslara fren kuvveti ekler
    const regenF = harvest / Math.max(u, 4);
    // Brake-by-wire: arka geri kazanım, arka sürtünme frenini ikame eder (toplam arka fren sabit kalır)
    const rearDemand = Fb * (1 - brakeBias) / 2;
    const coastRegen = brk < 0.02 ? regenF : 0;
    const rearW = k => Math.max(rearDemand * brakeEff(k), coastRegen / 2);
    const FbW = [Fb * brakeBias / 2 * brakeEff(0), Fb * brakeBias / 2 * brakeEff(1), rearW(2), rearW(3)];

    // ---- Tekerlek kuvvetleri ----
    const cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    const fx = cy, fz = sy, rxw = -sy, rzw = cy; // ileri ve sağ vektörleri (dünya)
    const wheelPos = [[this.a, -tw / 2], [this.a, tw / 2], [-this.b, -tw / 2], [-this.b, tw / 2]];
    let FxB = 0, FyB = 0, Mz = 0;
    const steerW = [delta, delta, 0, 0];
    // Diferansiyel: iç-dış tekerlek dağılımı
    const diff = this.setup.diff;
    let offCount = 0;
    const B = 12.5, C = 1.42, E = 0.15;
    const surfDragTotal = { v: 0 };
    let maxSlip = 0;
    for (let k = 0; k < 4; k++) {
      const [px, py] = wheelPos[k];
      // tekerleğin pist yanal konumu
      const wx = this.x + fx * px + rxw * py, wz = this.z + fz * px + rzw * py;
      const dW = (wx - loc.x) * loc.rx + (wz - loc.z) * loc.rz + 0; // loc.x/z merkez hattında s noktası
      const sname = track.surfaceAt(loc.i, dW);
      this.surf[k] = sname;
      const surf = SURFACE[sname] || SURFACE.asphalt;
      if (sname !== 'asphalt' && sname !== 'kerb' && sname !== 'pit') offCount++;
      // tekerlek hızı (gövde)
      const vxw = u - this.r * py;
      const vyw = this.v + this.r * px;
      const ds = steerW[k];
      const cd = Math.cos(ds), sd = Math.sin(ds);
      const vlong = vxw * cd + vyw * sd;
      const vlat = -vxw * sd + vyw * cd;
      const alpha = Math.atan2(vlat, Math.max(Math.abs(vlong), 2.5));
      // tutuş
      // arka lastikler daha geniş (2026: ön 280 mm, arka 375 mm) -> arkada ek yanal tutuş
      let mu = (k < 2 ? 1.86 : 2.02) * this.tyreGrip(k) * surf.grip * this.gripScale * (1 + this.rubber * 0.03);
      if (arcade) mu *= 1.12;
      const Fz0 = 2600;
      mu *= clamp(1 - 0.07 * (Fz[k] / Fz0 - 1), 0.75, 1.1);
      if (k < 2) mu *= 1 - 0.18 * dmg.frontWing * 0; // ön kanat etkisi aero üzerinden
      if ((k % 2 === 0 && dmg.suspL > 0) || (k % 2 === 1 && dmg.suspR > 0)) mu *= 1 - 0.25 * (k % 2 === 0 ? dmg.suspL : dmg.suspR);
      const Fmax = mu * Fz[k];
      const Ba = B * alpha;
      let Fy = -Fmax * Math.sin(C * Math.atan(Ba - E * (Ba - Math.atan(Ba))));
      // boyuna talep
      let Fx = 0;
      if (k >= 2) {
        const share = k === 2 ? 0.5 - (diff - 0.5) * 0 : 0.5;
        Fx += Fdrive * share;
        Fx -= engBrake * 0.5;
      }
      Fx -= FbW[k] * Math.sign(vlong || 1);
      // sürtünme elipsi
      const tot = Math.hypot(Fx, Fy);
      let slipK = 0;
      this.locked[k] = false;
      if (tot > Fmax) {
        const over = tot / Fmax;
        slipK = clamp((over - 1) * 2, 0, 1);
        const isBraking = Fx < 0 && FbW[k] > 0;
        const assist = isBraking ? (this.assists.abs || arcade) : (this.assists.tc || arcade);
        if (assist) {
          // yardım: boyuna kuvveti kalan tutuşa kırp
          const fyAbs = Math.min(Math.abs(Fy), Fmax);
          const room = Math.sqrt(Math.max(0, Fmax * Fmax - fyAbs * fyAbs));
          Fx = Math.sign(Fx) * Math.min(Math.abs(Fx), room * 0.97);
          slipK *= 0.3;
        } else {
          // kilitlenme/patinaj: kayma sürtünmesi, yanal tutuş düşer
          const slide = Fmax * 0.88;
          const scale = slide / tot;
          Fx *= scale; Fy *= scale * (isBraking ? 0.55 : 0.75);
          if (isBraking) this.locked[k] = true;
        }
      }
      this.slip[k] = Math.max(slipK, clamp(Math.abs(alpha) / 0.2 - 0.6, 0, 1));
      maxSlip = Math.max(maxSlip, this.slip[k]);
      // yüzey sürüklemesi
      const sd2 = surf.drag * clamp(Math.abs(u) / 25, 0, 1.2);
      surfDragTotal.v += sd2;
      // gövdeye döndür
      const fbx = Fx * cd - Fy * sd;
      const fby = Fx * sd + Fy * cd;
      FxB += fbx; FyB += fby;
      Mz += px * fby - py * fbx;
      // lastik ısınması ve aşınma
      const slipPower = Math.abs(Fy * vlat) + Math.abs(Fx) * (slipK * 3 + 0.02) * Math.abs(vlong) * 0.3;
      const amb = this.trackTemp * 0.6 + this.airTemp * 0.4;
      const cool = (this.tyreTemp[k] - amb) * (0.018 + 0.0012 * Math.abs(u)) * (1 + this.wet * 2.5);
      this.tyreTemp[k] += (slipPower * 0.00022 + Math.abs(Fx) * Math.abs(vlong) * 0.0000012 + Fz[k] * Math.abs(u) * 0.0000009 - cool) * dt;
      const c = COMPOUNDS[this.compound];
      let wr = slipPower * 3.2e-8 * c.wear * this.wearScale;
      if (this.tyreTemp[k] > c.tMax) wr *= 1 + (this.tyreTemp[k] - c.tMax) * 0.04;
      if (c.wet === 0) wr *= 1; else wr *= 1 + Math.max(0, 0.3 - this.wet) * 6; // kuru zeminde ıslak lastik hızla erir
      if (this.locked[k]) wr += 1.2e-4 * this.wearScale * Math.abs(u) * dt * 60;
      this.tyreWear[k] = Math.min(1, this.tyreWear[k] + wr * dt);
      if (this.tyreWear[k] >= 0.995 && !dmg.puncture[k]) dmg.puncture[k] = true;
      // fren sıcaklığı
      const bp = FbW[k] * Math.abs(u);
      this.brakeTemp[k] += (bp * 0.00055 - (this.brakeTemp[k] - this.airTemp) * (0.06 + 0.004 * Math.abs(u))) * dt;
      // görsel tekerlek dönüşü
      const wheelR = 0.36;
      this.wheelSpin[k] = (this.wheelSpin[k] + (this.locked[k] ? 0 : vlong / wheelR) * dt) % (Math.PI * 2);
    }
    this.wheelsOff = offCount;
    this.offTrack = offCount >= 4;
    this.spinning = maxSlip > 0.85 && Math.abs(this.v) > 3;

    // Yokuş/eğim etkisi
    const gradeF = -m * G * Math.sin(Math.atan(grade));
    // pist yön vektörü ile araç yönü arasındaki ilişki
    const tdot = fx * loc.tx + fz * loc.tz, rdot = fx * loc.rx + fz * loc.rz;
    FxB += gradeF * tdot;
    FyB += gradeF * rdot * -1 * 0;
    // eğimli viraj: yerçekiminin yanal bileşeni
    FyB += -m * G * Math.sin(bank) * (rxw * loc.rx + rzw * loc.rz);
    // aerodinamik sürükleme, yuvarlanma ve yüzey sürüklemesi
    const roll = 0.012 * (weight + downforce);
    FxB -= drag + roll * Math.sign(u) * (Math.abs(u) > 0.3 ? 1 : 0) + surfDragTotal.v * Math.sign(u);

    // Stabilite yardımı (arcade)
    if (arcade || this.assists.stability) {
      const desiredR = u * Math.tan(delta) / wb;
      Mz += (desiredR - this.r) * 4200;
      this.v *= 1 - 1.2 * dt;
    }

    // ---- Entegrasyon (yarı-örtük Euler, gövde ekseni) ----
    let du = FxB / m + this.r * this.v;
    let dv = FyB / m - this.r * u;
    const dr = Mz / this.Iz;
    this.u += du * dt;
    this.v += dv * dt;
    this.r += dr * dt;
    // düşük hız sönümleme
    if (Math.abs(this.u) < 1.5) {
      this.v *= 1 - 6 * dt; this.r *= 1 - 6 * dt;
      if (thr < 0.05 && Math.abs(this.u) < 0.4) { this.u *= 1 - 10 * dt; }
    }
    if (this.u < -6) this.u = -6;
    if (brk > 0.1 && this.u < 0.5 && this.u > -0.5 && thr < 0.05) this.u = 0;
    // geri vites (fren basılıyken durmuşsa)
    if (input.reverse && this.u < 1) this.u = Math.max(-4, this.u - 4 * dt);
    this.ax = this.ax * 0.8 + (du - this.r * this.v) * 0.2;
    this.ay = this.ay * 0.8 + (dv + this.r * u) * 0.2;

    this.yaw += this.r * dt;
    const vxw = this.u * cy - this.v * sy;
    const vzw = this.u * sy + this.v * cy;
    const px0 = this.x, pz0 = this.z;
    this.x += vxw * dt; this.z += vzw * dt;
    this.distance += Math.hypot(this.x - px0, this.z - pz0);

    // ---- Duvar çarpışması (pist modeline göre sürekli bariyer) ----
    this.wallHit = Math.max(0, this.wallHit - dt);
    const loc2 = track.locate(this.x, this.z, this.ti, this._loc2 || (this._loc2 = {}));
    const edgeL = track.edgeL[loc2.i], edgeR = track.edgeR[loc2.i];
    const half = 1.0;
    let hit = 0;
    if (loc2.d > edgeR - half) hit = 1;
    else if (loc2.d < -(edgeL - half)) hit = -1;
    this.touchingWall = Math.max(0, (this.touchingWall || 0) - dt);
    if (hit) {
      this.touchingWall = 0.3;
      const lim = hit > 0 ? edgeR - half : -(edgeL - half);
      const push = lim - loc2.d;
      this.x += loc2.rx * push; this.z += loc2.rz * push;
      // hızın pist yanal bileşeni
      const vn = vxw * loc2.rx + vzw * loc2.rz;
      const vt = vxw * loc2.tx + vzw * loc2.tz;
      if (vn * hit > 0) {
        const impact = Math.abs(vn);
        const e = 0.25;
        const newVn = -vn * e;
        const newVt = vt * Math.max(0.3, 1 - impact * 0.03);
        const nx = loc2.tx * newVt + loc2.rx * newVn, nz = loc2.tz * newVt + loc2.rz * newVn;
        this.u = nx * cy + nz * sy;
        this.v = -nx * sy + nz * cy;
        this.r *= 0.4;
        this.r += -hit * impact * 0.04 * Math.sign(this.u);
        this.applyImpact(impact, hit < 0 ? 'L' : 'R', 'wall');
      }
    }
    const f2 = track.frameAt(loc2.s, 0, this._f2 || (this._f2 = {}));
    const dd = (this.x - f2.x) * f2.rx + (this.z - f2.z) * f2.rz;
    this.y = f2.y + dd * Math.sin(f2.bank);
    // Görsel pitch/roll
    const gradeAng = Math.atan(f2.grade);
    const along = Math.cos(this.yaw) * f2.tx + Math.sin(this.yaw) * f2.tz;
    const lat = Math.cos(this.yaw) * f2.rx + Math.sin(this.yaw) * f2.rz;
    this.pitch = -gradeAng * along + clamp(this.ax * -0.0022, -0.02, 0.02);
    this.roll = f2.bank * along + gradeAng * lat * 0 + clamp(this.ay * 0.0015, -0.02, 0.02);
    // kerb titreşimi
    let bump = 0;
    for (let k = 0; k < 4; k++) bump += (SURFACE[this.surf[k]] || SURFACE.asphalt).bump;
    this.heave = bump > 0 ? (Math.random() - 0.5) * 0.012 * bump * clamp(Math.abs(u) / 30, 0, 1) : 0;
    this.s = loc2.s; this.d = dd; this.ti = loc2.i;
  }

  applyImpact(impact, side, kind, frontal = true) {
    if (impact < 2) return;
    this.wallHit = 0.4; this.lastImpact = impact;
    const sev = clamp((impact - 3) / 25, 0, 1);
    if (this.mode === 'arcade') return; // arcade: kozmetik
    // ön kanat yalnız önden temasta (veya duvarda) hasar alır; yandan temas zemine/yan kasaya az hasar verir
    if (kind === 'wall' || frontal) this.damage.frontWing = clamp(this.damage.frontWing + sev * (kind === 'wall' ? 0.7 : 0.5), 0, 1);
    else this.damage.floor = clamp(this.damage.floor + sev * 0.12, 0, 1);
    if (impact > 9) {
      if (side === 'L') this.damage.suspL = clamp(this.damage.suspL + sev * 0.6, 0, 1);
      else this.damage.suspR = clamp(this.damage.suspR + sev * 0.6, 0, 1);
      this.damage.floor = clamp(this.damage.floor + sev * 0.3, 0, 1);
    }
    if (impact > 14 && Math.random() < 0.4) {
      const k = (side === 'L' ? 0 : 1) + (Math.random() < 0.5 ? 0 : 2);
      this.damage.puncture[k] = true;
    }
    if (impact > 26 || this.damage.suspL >= 0.98 || this.damage.suspR >= 0.98) this.retired = this.mode === 'pro' || impact > 34;
  }

  newTyres(compound) {
    this.compound = compound;
    const c = COMPOUNDS[compound];
    this.tyreTemp = [c.tMin - 25, c.tMin - 25, c.tMin - 25, c.tMin - 25]; // ısıtıcı battaniyeleri 2026'da var ama sınırlı
    this.tyreWear = [0, 0, 0, 0];
    this.damage.puncture = [false, false, false, false];
    this.tyreLaps = 0;
  }
}

export { GEAR_TOP_KPH, REV_LIMIT };
