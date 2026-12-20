// Formula Apex 26 — Yarış oturumu: kurallar, zamanlama, pit, bayraklar, hava, telsiz olayları
import { CarPhysics, PHYS_DT, COMPOUNDS } from './physics.js';
import { AIDriver, buildSpeedProfile } from './ai.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const WEATHER_PRESETS = {
  clear: { name: 'Açık', rain: [0, 0], clouds: 0.1 },
  cloudy: { name: 'Bulutlu', rain: [0, 0], clouds: 0.7 },
  light: { name: 'Hafif yağmur', rain: [0.35, 0.35], clouds: 0.9 },
  heavy: { name: 'Şiddetli yağmur', rain: [0.85, 0.85], clouds: 1 },
  changing: { name: 'Değişken', rain: [0, 0.6], clouds: 0.8 },
  drying: { name: 'Kuruyan pist', rain: [0.5, 0], clouds: 0.6 },
};

// Basit deterministik RNG
export function mulberry32(a) {
  return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}

export class RaceSession {
  constructor(opts) {
    this.track = opts.track;
    this.teams = opts.teams; // id -> team
    this.drivers = opts.drivers;
    this.settings = Object.assign({
      session: 'race', laps: 5, difficulty: 85, mode: 'sim', weather: 'clear', timeOfDay: 'day',
      wearScale: 1, fuelScale: 1, startCompound: 'M', formationLap: false, safetyCar: true, damage: true,
      playerDriverId: null, gridOrder: null, aiCount: 21, seed: 12345, plannedStopLap: 0, plannedCompound: 'H',
    }, opts.settings || {});
    this.rng = mulberry32(this.settings.seed);
    this.time = 0; this.raceTime = 0;
    this.state = 'grid'; // grid | formation | lights | racing | finished
    this.lights = 0; this.lightsTimer = 0; this.lightsOutAt = 0;
    this.events = []; // telsiz/olay kuyruğu
    this.flags = { yellow: new Set(), vsc: false, sc: false, red: false, blue: null };
    this.scTimer = 0; this.vscTimer = 0;
    this.fastestLap = null;
    this.results = null;
    this.weather = this.makeWeather(this.settings.weather);
    this.wet = this.weather.startWet;
    this.rubber = 0;
    this.sectorBest = [Infinity, Infinity, Infinity];
    this.setupEntries();
  }

  makeWeather(key) {
    const p = WEATHER_PRESETS[key] || WEATHER_PRESETS.clear;
    // yağış zaman çizelgesi (yarış süresinin oranı)
    const r0 = p.rain[0], r1 = p.rain[1];
    const changeAt = 0.3 + this.rng() * 0.3;
    return { key, preset: p, r0, r1, changeAt, clouds: p.clouds, startWet: r0 > 0 ? Math.min(1, r0 * 1.1) : 0, rainNow: r0 };
  }

  get isRace() { return this.settings.session === 'race' || this.settings.session === 'sprint'; }

  setupEntries() {
    const t = this.track, st = this.settings;
    let order = st.gridOrder ? st.gridOrder.slice() : this.drivers.map(d => d.id);
    if (!st.gridOrder) {
      // performansa göre yaklaşık grid + biraz rastgelelik
      order.sort((a, b) => this.estimatePace(b) - this.estimatePace(a) + (this.rng() - 0.5) * 0.02);
    }
    if (st.session !== 'race' && st.session !== 'sprint' && st.session !== 'practice') order = order.filter(id => id === st.playerDriverId);
    if (st.session === 'practice' && !st.practiceTraffic) order = order.filter(id => id === st.playerDriverId);
    if (st.aiCount < 21) {
      const keep = new Set([st.playerDriverId]);
      for (const id of order) { if (keep.size >= st.aiCount + 1) break; keep.add(id); }
      order = order.filter(id => keep.has(id));
    }
    const wetStart = this.wet;
    const raceFrac = st.laps / Math.max(1, t.def.laps || 50);
    this.entries = order.map((id, k) => {
      const driver = this.drivers.find(d => d.id === id);
      const team = this.teams[driver.team];
      const isPlayer = id === st.playerDriverId;
      let compound = st.startCompound;
      if (!isPlayer) {
        compound = wetStart > 0.6 ? 'W' : wetStart > 0.25 ? 'I' : (raceFrac > 0.3 ? (this.rng() < 0.6 ? 'M' : (this.rng() < 0.5 ? 'S' : 'H')) : 'S');
      } else if (wetStart > 0.25 && (compound === 'S' || compound === 'M' || compound === 'H')) compound = st.startCompound;
      const fuel = Math.min(110, 8 + 70 * raceFrac * 1.02);
      const car = new CarPhysics(t, {
        perf: team.performance, mode: isPlayer ? st.mode : (st.mode === 'arcade' ? 'arcade' : 'sim'),
        assists: isPlayer ? st.assists : { abs: true, tc: true, steer: true, autoGear: true },
        compound, fuel: st.session === 'race' || st.session === 'sprint' ? fuel : 12, wearScale: st.wearScale,
        setup: isPlayer ? st.setup : undefined,
      });
      car.fuelScale = st.fuelScale;
      car.wet = this.wet;
      car.newTyres(compound);
      // ısıtıcılar: başlangıçta lastikler pencereye yakın
      const c = COMPOUNDS[compound];
      car.tyreTemp = car.tyreTemp.map(() => c.tMin - 8);
      const slot = t.grid[Math.min(k, t.grid.length - 1)];
      if (st.session === 'race' || st.session === 'sprint') car.placeAt(slot.s, slot.d);
      else { const b = t.pit.boxes[k % t.pit.boxes.length]; car.placeAt(t.wrapS(b.s + 40), t.pit.laneD); car.inPitLane = true; car.pitLimiter = true; }
      const e = {
        id, driver, team, car, isPlayer, grid: k + 1,
        lap: 0, lapStart: 0, lastLap: null, bestLap: null, laps: [], sector: 0, sectorStart: 0, sectors: [null, null, null], bestSectors: [Infinity, Infinity, Infinity],
        progress: 0, position: k + 1, penalties: 0, pendingDT: 0, warnings: 0, pitStops: 0, compoundsUsed: new Set([compound]),
        inPit: false, pitRequest: null, pitService: null, finished: false, finishTime: null, retired: false, lapValid: true,
        lastLineTime: null, gapAhead: null, gapBehind: null, ahead: null, prevS: car.s, startedLap: false, offTimer: 0,
        stint: { compound, startLap: 0 }, boxIndex: Math.max(0, Object.keys(this.teams).indexOf(driver.team)),
      };
      if (!isPlayer) {
        e.ai = new AIDriver(car, driver, t, { difficulty: st.difficulty, rng: this.rng });
        e.ai.updateProfile(true);
        e.ai.mistakeTimer = 5 + this.rng() * 20;
        // strateji
        e.strategy = this.planStrategy(e);
      }
      // Grid'de başlıyorsa bir önceki geçiş çizgisi sayılmaz
      e.lap = (st.session === 'race' || st.session === 'sprint') ? 0 : 0;
      return e;
    });
    this.player = this.entries.find(e => e.isPlayer);
    if (!this.isRace) this.state = 'racing';
  }

  estimatePace(id) {
    const d = this.drivers.find(x => x.id === id);
    const p = this.teams[d.team].performance;
    return (p.power + p.aero) / 2 + (d.skills.quali - 0.88) * 0.25;
  }

  planStrategy(e) {
    const laps = this.settings.laps;
    if (laps < 8) return { stops: [] };
    const c = e.car.compound;
    const next = c === 'S' ? 'M' : c === 'M' ? 'H' : 'M';
    const at = Math.round(laps * (0.42 + (this.rng() - 0.5) * 0.15));
    return { stops: [{ lap: at, compound: next }] };
  }

  // ---- Telsiz/olay ----
  emit(type, text, data = {}, forPlayer = true) {
    this.events.push({ type, text, t: this.time, forPlayer, ...data });
  }

  startLights() {
    if (this.state !== 'grid' && this.state !== 'formation') return;
    this.state = 'lights'; this.lights = 0; this.lightsTimer = 0;
    this.holdTime = 0.2 + this.rng() * 2.8;
    for (const e of this.entries) e.startS = e.car.s;
    this.emit('lights', 'Işıklar yanmaya başlıyor…', {}, true);
  }

  // ---- Ana adım ----
  step(dt, playerInput) {
    this.time += dt;
    const t = this.track;
    // ışıklar
    if (this.state === 'lights') {
      this.lightsTimer += dt;
      const n = Math.min(5, Math.floor(this.lightsTimer / 1.0) + 1);
      if (n !== this.lights) this.lights = n;
      if (this.lightsTimer > 5 + this.holdTime) {
        this.state = 'racing'; this.lights = 0; this.lightsOutAt = this.time; this.raceTime = 0;
        for (const e of this.entries) { e.lapStart = 0; e.sectorStart = 0; }
        this.emit('start', 'Işıklar söndü! Yarış başladı!', {}, true);
      }
    }
    if (this.state === 'racing') this.raceTime += dt;
    this.updateWeather(dt);
    const holdStart = this.state === 'grid' || this.state === 'lights';
    const ctx = { cars: this.entries.filter(e => !e.retired).map(e => ({ car: e.car, inPit: e.car.inPitLane, entry: e })), noOvertake: this.flags.sc || this.flags.vsc, holdStart, qualifying: this.settings.session === 'quali' };
    // slipstream/dirty air
    this.computeAeroInteractions();
    for (const e of this.entries) {
      const car = e.car;
      car.wet = this.wet; car.rubber = this.rubber;
      car.inPitLane = t.pitOffset[car.ti] > t.halfW[car.ti] + 1 && Math.abs(car.d - t.pit.laneD) < t.pitWidth * 0.75;
      let inp;
      if (e.finished && this.isRace) {
        // yavaşlama turu
        inp = e.ai ? e.ai.computeInput(dt, ctx) : { ...playerInput };
        if (e.ai) { e.ai.speedCap = 40; } else { inp.throttle = Math.min(inp.throttle || 0, 0.5); }
      } else if (e.pitService) {
        inp = { throttle: 0, brake: 1, steer: 0 };
        this.updatePitService(e, dt);
      } else if (e.isPlayer) {
        inp = playerInput || { throttle: 0, brake: 0, steer: 0 };
        if (e.autoPilot) inp = e.autoPilot.computeInput(dt, ctx);
      } else {
        if (e.ai) {
          this.aiRaceLogic(e);
          inp = e.ai.computeInput(dt, ctx);
        }
      }
      if (holdStart) {
        // grid'de bekle: el freni; erken kalkış tespiti
        // Oyuncu: otomatik debriyaj açıkken araç ışıklar sönene kadar tutulur (gaz sadece devri yükseltir).
        // Profesyonel modda debriyaj yardımı yoksa: fren basmadan gaz verirsen araç kalkar -> erken kalkış.
        const manualClutch = e.isPlayer && !e.autoPilot && this.settings.mode === 'pro' && this.settings.assists?.autoClutch === false;
        if (this.state === 'lights' && manualClutch && inp.throttle > 0.3) {
          const moved = Math.abs(t.wrapS(car.s - e.startS + t.L / 2) - t.L / 2);
          if (moved > 0.8 && !e.jumpStart) { e.jumpStart = true; e.penalties += 5; this.emit('penalty', 'Erken kalkış! 5 saniye zaman cezası.', {}, true); }
        }
        const rev = inp.throttle || 0;
        inp = manualClutch ? { ...inp, brake: Math.max(inp.brake || 0, inp.throttle > 0.3 ? 0 : 1) } : { ...inp, throttle: 0, brake: 1 };
        e._holdRpm = e.isPlayer ? 4500 + rev * 7500 : 9000;
      }
      // VSC/SC hız sınırı
      const capAi = e.ai || e.autoPilot;
      if ((this.flags.vsc || this.flags.sc) && capAi && !e.pitService) {
        const prof = capAi.profile[car.ti];
        capAi.speedCap = this.flags.sc ? Math.min(prof * 0.62, 50) : Math.min(prof * 0.65, 42);
      } else if (capAi && !e.finished) capAi.speedCap = Infinity;
      car.step(dt, inp);
      if (holdStart && e._holdRpm) car.rpm = e._holdRpm;
      this.updateTiming(e, dt);
    }
    this.resolveCollisions();
    this.updatePositions();
    this.updateFlags(dt);
    if (this.isRace && this.state === 'racing') this.checkFinish();
  }

  computeAeroInteractions() {
    const es = this.entries;
    const L = this.track.L;
    for (const e of es) { e.car.slipstream = 0; e.car.dirtyAir = 0; }
    for (const a of es) {
      for (const b of es) {
        if (a === b || b.car.inPitLane || a.car.inPitLane) continue;
        let g = b.car.s - a.car.s; if (g < -L / 2) g += L; if (g > L / 2) g -= L;
        if (g <= 2 || g > 60) continue;
        const lat = Math.abs(b.car.d - a.car.d);
        if (lat > 3) continue;
        const k = 1 - lat / 3;
        a.car.slipstream = Math.max(a.car.slipstream, clamp(1 - g / 60, 0, 1) * k * clamp(a.car.u / 50, 0, 1));
        a.car.dirtyAir = Math.max(a.car.dirtyAir, clamp(1 - g / 30, 0, 1) * k);
      }
    }
  }

  // ---- Zamanlama ----
  updateTiming(e, dt) {
    const t = this.track, car = e.car;
    const s = car.s, ps = e.prevS;
    e.prevS = s;
    if (this.state !== 'racing') return;
    const now = this.raceTime;
    // sektör çizgileri
    const crossed = (x) => (ps < x && s >= x && s - ps < 100);
    for (let k = 0; k < 2; k++) {
      if (crossed(t.sectors[k]) && e.startedLap) {
        e.sectors[k] = now - e.sectorStart; e.sectorStart = now; e.sector = k + 1;
        if (e.sectors[k] < e.bestSectors[k]) e.bestSectors[k] = e.sectors[k];
        if (e.sectors[k] < this.sectorBest[k]) this.sectorBest[k] = e.sectors[k];
      }
    }
    // pist sınırları (4 tekerlek dışarıda, yalnız yarış yüzeyinden kazanç sağlayan virajlarda)
    const onPitBlend = t.pitOffset[car.ti] > 0.5 && Math.sign(car.d) === t.pit.side; // pit giriş/çıkış şeridi sayılmaz
    if (car.wheelsOff >= 4 && !car.inPitLane && !onPitBlend && Math.abs(car.d) < t.halfW[car.ti] + 8 && car.u > 15) {
      e.offTimer += dt;
      if (e.offTimer > 0.4 && !e.offCounted) {
        e.offCounted = true;
        e.lapValid = false;
        if (this.isRace) {
          e.warnings++;
          if (e.warnings === 3 && e.isPlayer) this.emit('flag', 'Siyah-beyaz bayrak: pist sınırı son uyarı.', {}, true);
          else if (e.warnings > 3) { e.penalties += 5; e.warnings = 0; if (e.isPlayer) this.emit('penalty', 'Pist sınırlarını aştığın için 5 saniye ceza.', {}, true); }
          else if (e.isPlayer) this.emit('flag', `Pist sınırı uyarısı (${e.warnings}/3).`, {}, true);
        } else if (e.isPlayer) this.emit('flag', 'Pist sınırı: tur zamanı geçersiz.', {}, true);
      }
    } else { e.offTimer = 0; if (car.wheelsOff < 2) e.offCounted = false; }
    // pit yolu hız sınırı
    if (car.inPitLane && !e.pitService && car.u > t.pit.speedLimit + 1.2) {
      e.pitSpeeding = (e.pitSpeeding || 0) + dt;
      if (e.pitSpeeding > 0.5 && !e.pitSpeedPenalized) {
        e.pitSpeedPenalized = true;
        if (car.u > t.pit.speedLimit + 4) { e.pendingDT++; if (e.isPlayer) this.emit('penalty', 'Pit yolunda hız ihlali: geçiş (drive-through) cezası.', {}, true); }
        else { e.penalties += 5; if (e.isPlayer) this.emit('penalty', 'Pit yolunda hız ihlali: 5 saniye ceza.', {}, true); }
      }
    } else if (!car.inPitLane) { e.pitSpeeding = 0; e.pitSpeedPenalized = false; }
    // başlangıç/bitiş çizgisi
    if (ps > t.L - 80 && s < 80) {
      if (!e.startedLap) { e.startedLap = true; e.lapStart = now; e.sectorStart = now; e.lap = 1; e.lapValid = true; this.onLapStart(e); return; }
      const lt = now - e.lapStart;
      e.sectors[2] = now - e.sectorStart;
      if (e.sectors[2] < e.bestSectors[2]) e.bestSectors[2] = e.sectors[2];
      if (e.sectors[2] < this.sectorBest[2]) this.sectorBest[2] = e.sectors[2];
      e.lastLap = lt; e.laps.push({ time: lt, valid: e.lapValid, compound: car.compound });
      if (e.lapValid && (!e.bestLap || lt < e.bestLap)) e.bestLap = lt;
      if (e.lapValid && (!this.fastestLap || lt < this.fastestLap.time)) {
        const had = !!this.fastestLap;
        this.fastestLap = { time: lt, id: e.id, lap: e.lap };
        if (e.isPlayer && had && this.isRace) this.emit('radio', 'En hızlı tur bizde! Harika gidiyorsun.', {}, true);
      }
      e.lap++; e.lapStart = now; e.sectorStart = now; e.lapValid = true; e.sector = 0;
      car.tyreLaps++;
      this.onLapStart(e);
    }
  }

  onLapStart(e) {
    const car = e.car;
    car.harvestLap = 0; car.deployLap = 0;
    // Overtake Mode: algılama noktasında öndeki araca 1 sn içinde
    if (this.isRace && e.lap > 1 && !this.flags.sc && !this.flags.vsc) {
      const gap = e.gapAhead;
      if (gap != null && gap < 1.0) {
        car.overtakeEnergy = 0.5e6;
        // AI otomatik kullanır; oyuncu O tuşu / OT düğmesiyle etkinleştirir
        if (e.isPlayer) { car.overtakeReady = true; car.overtakeMode = false; this.emit('aero', 'Overtake Mode hazır! Öndeki araçla fark 1 saniyenin altında. O tuşuyla etkinleştir.', {}, true); }
        else car.overtakeMode = true;
      } else { car.overtakeMode = false; car.overtakeReady = false; car.overtakeEnergy = 0; }
    }
    if (e.isPlayer && this.isRace && e.lap > 1) this.playerLapRadio(e);
    this.rubber = clamp(this.rubber + 0.02, 0, 1);
  }

  playerLapRadio(e) {
    const car = e.car;
    const lapsLeft = this.settings.laps - e.lap + 1;
    if (lapsLeft === 1) { this.emit('radio', 'Son tur, pozisyonunu koru.', {}, true); return; }
    const msgs = [];
    if (e.gapAhead != null && e.position > 1) msgs.push(`Öndeki araçla farkımız ${e.gapAhead.toFixed(1).replace('.', ',')} saniye.`);
    const rearT = (car.tyreTemp[2] + car.tyreTemp[3]) / 2, c = COMPOUNDS[car.compound];
    if (rearT > c.tMax + 6) msgs.push('Arka lastiklerin aşırı ısınıyor.');
    const batt = Math.round(car.battery / car.batteryMax * 100);
    if (batt < 40) msgs.push(`Batarya seviyen yüzde ${batt}.`);
    const wear = Math.max(...car.tyreWear);
    if (wear > 0.65 && lapsLeft > 2) msgs.push('Lastikler bitiyor, pit stratejisini düşünelim.');
    if (car.damage.frontWing > 0.25) msgs.push('Ön kanatta hasar tespit ettik.');
    if (this.weather.r1 > 0.2 && this.wet < 0.1 && this.raceTime / Math.max(1, this.estimatedRaceTime()) > this.weather.changeAt - 0.15) msgs.push('Yağmurun beş dakika içerisinde başlamasını bekliyoruz.');
    if (msgs.length) this.emit('radio', msgs[Math.floor(this.rng() * msgs.length)], {}, true);
  }

  estimatedRaceTime() { return this.settings.laps * this.track.L / 55; }

  // ---- Pit ----
  requestPit(e, compound, wing = false) {
    e.pitRequest = { compound: compound || e.car.compound, wing };
    if (e.ai) { e.ai.pitPhase = 'entry'; e.ai.stopTarget = this.track.pit.boxes[e.boxIndex % this.track.pit.boxes.length].s; }
    if (e.isPlayer) this.emit('radio', 'Bu tur pite giriyoruz. Box, box.', {}, true);
  }

  aiRaceLogic(e) {
    const car = e.car, ai = e.ai;
    if (!this.isRace || e.pitRequest || e.finished || this.state !== 'racing') return;
    const lapsLeft = this.settings.laps - e.lap;
    // hava değişimi
    const c = COMPOUNDS[car.compound];
    let want = null;
    if (this.wet > 0.62 && c.wet < 2) want = 'W';
    else if (this.wet > 0.28 && c.wet === 0) want = 'I';
    else if (this.wet < 0.18 && c.wet > 0 && lapsLeft > 1) want = lapsLeft > 12 ? 'M' : 'S';
    // aşınma
    const wear = Math.max(...car.tyreWear);
    const thr = 0.62 + (ai.sk.tyres - 0.85) * 0.5;
    if (!want && wear > thr && lapsLeft > 2) want = lapsLeft > 15 ? 'H' : lapsLeft > 7 ? 'M' : 'S';
    // planlı durak
    if (!want && e.strategy?.stops?.length) {
      const st = e.strategy.stops[0];
      if (e.lap >= st.lap && lapsLeft > 1) { want = st.compound; e.strategy.stops.shift(); }
    }
    // hasar
    if (!want && car.damage.frontWing > 0.45 && lapsLeft > 2) want = car.compound;
    if (car.damage.puncture.some(x => x)) want = want || (lapsLeft > 10 ? 'H' : 'M');
    // ceza servisi
    if (e.pendingDT > 0 && !want) { e.serveDT = true; want = null; ai.pitPhase = 'entry'; ai.stopTarget = null; e.pitRequest = { driveThrough: true }; return; }
    if (want && this.track.wrapS(car.s - this.track.pit.sIn + 1200) < 900) this.requestPit(e, want, car.damage.frontWing > 0.3);
  }

  updatePitLogic(e) { /* oyuncu için UI tarafından requestPit çağrılır */ }

  beginPitService(e) {
    const car = e.car;
    const req = e.pitRequest || { compound: car.compound };
    const crew = e.team.performance.pitCrew;
    let service = 2.0 + (1 - crew) * 6 + this.rng() * 0.5;
    let error = 0;
    if (this.rng() < 0.06 * (1.6 - crew)) { error = 1.5 + this.rng() * 3; service += error; }
    if (req.wing) service += 6.5;
    e.pitService = { t: 0, total: service, req, error, phase: 'jackUp', released: false };
    if (e.isPlayer && error > 0) this.emit('radio', 'Lastik değişiminde gecikme var, bekle…', {}, true);
  }

  updatePitService(e, dt) {
    const ps = e.pitService, car = e.car;
    ps.t += dt;
    const T = ps.total;
    // animasyon fazları (render katmanı okur)
    ps.phase = ps.t < 0.4 ? 'jackUp' : ps.t < T * 0.45 ? 'wheelsOff' : ps.t < T - 0.4 ? 'wheelsOn' : ps.t < T ? 'jackDown' : 'release';
    if (ps.phase === 'wheelsOn' && !ps.changed) {
      ps.changed = true;
      car.newTyres(ps.req.compound || car.compound);
      if (ps.req.wing) { car.damage.frontWing = 0; car.damage.rearWing = 0; }
      e.compoundsUsed.add(car.compound);
      e.stint = { compound: car.compound, startLap: e.lap };
      // pit sırasında enerji ve fren soğuması
      car.brakeTemp = car.brakeTemp.map(x => Math.max(300, x - 200));
    }
    if (ps.t >= T) {
      // güvenli bırakma: arkadan pit yolunda yaklaşan araç var mı?
      const t = this.track;
      const danger = this.entries.some(o => o !== e && o.car.inPitLane && !o.pitService && (() => { let g = car.s - o.car.s; if (g < 0) g += t.L; return g > 0 && g < 14; })());
      if (danger && ps.t < T + 3) return;
      e.pitStops++;
      e.pitService = null;
      e.pitRequest = null;
      const ai = e.ai || e.autoPilot;
      if (ai) { ai.pitPhase = 'exit'; ai.stopTarget = null; ai.updateProfile(true); }
      if (e.isPlayer) {
        this.emit('radio', `Pit stop tamamlandı: ${ps.total.toFixed(1).replace('.', ',')} sn. ${COMPOUNDS[car.compound].name} lastiklerle çıkıyorsun.`, {}, true);
      }
    }
  }

  // ---- Çarpışmalar (araçlar arası) ----
  resolveCollisions() {
    const es = this.entries.filter(e => !e.retired || true);
    const L = this.track.L;
    const R = 0.95, off = 1.55;
    for (let a = 0; a < es.length; a++) {
      for (let b = a + 1; b < es.length; b++) {
        const A = es[a].car, B = es[b].car;
        let g = Math.abs(A.s - B.s); if (g > L / 2) g = L - g;
        if (g > 8) continue;
        if (Math.abs(A.y - B.y) > 3) continue; // köprü katmanları
        // her araç 2 daire
        const ca = Math.cos(A.yaw), sa = Math.sin(A.yaw), cb = Math.cos(B.yaw), sb = Math.sin(B.yaw);
        for (const ia of [-1, 1]) for (const ib of [-1, 1]) {
          const ax = A.x + ca * off * ia, az = A.z + sa * off * ia;
          const bx = B.x + cb * off * ib, bz = B.z + sb * off * ib;
          const dx = bx - ax, dz = bz - az;
          const dist = Math.hypot(dx, dz);
          if (dist < 2 * R && dist > 1e-4) {
            const nx = dx / dist, nz = dz / dist;
            const pen = 2 * R - dist;
            A.x -= nx * pen / 2; A.z -= nz * pen / 2;
            B.x += nx * pen / 2; B.z += nz * pen / 2;
            // dünya hızları
            const avx = A.u * ca - A.v * sa, avz = A.u * sa + A.v * ca;
            const bvx = B.u * cb - B.v * sb, bvz = B.u * sb + B.v * cb;
            const rel = (bvx - avx) * nx + (bvz - avz) * nz;
            if (rel < 0) {
              const jimp = -(1 + 0.3) * rel / 2;
              const navx = avx - jimp * nx, navz = avz - jimp * nz;
              const nbvx = bvx + jimp * nx, nbvz = bvz + jimp * nz;
              A.u = navx * ca + navz * sa; A.v = -navx * sa + navz * ca;
              B.u = nbvx * cb + nbvz * sb; B.v = -nbvx * sb + nbvz * cb;
              const imp = -rel;
              if (imp > 4 && this.settings.damage) { // hafif sürtünmeler hasar vermez
                // temas yönü: normal araç burnuna doğru mu? (önden temas -> ön kanat)
                const alongA = nx * ca + nz * sa, alongB = -(nx * cb + nz * sb);
                const sideA = (-nx * sa + nz * ca) > 0 ? 'R' : 'L', sideB = (nx * sb - nz * cb) > 0 ? 'R' : 'L';
                A.applyImpact(imp * 0.8, sideA, 'car', ia > 0 && alongA > 0.6);
                B.applyImpact(imp * 0.8, sideB, 'car', ib > 0 && alongB > 0.6);
                A.r += (this.rng() - 0.5) * imp * 0.03; B.r += (this.rng() - 0.5) * imp * 0.03;
                if ((es[a].isPlayer || es[b].isPlayer) && imp > 5 && this.time - (this.lastContactMsg ?? -99) > 10) { this.lastContactMsg = this.time; this.emit('contact', 'Temas var! Hasar kontrolü yapılıyor.', {}, true); }
              }
            }
          }
        }
      }
    }
  }

  updatePositions() {
    const L = this.track.L;
    for (const e of this.entries) {
      const lapBase = e.startedLap ? e.lap - 1 : -1;
      let s = e.car.s;
      if (!e.startedLap && s > L / 2) s -= L; // gridde çizginin arkası
      e.progress = e.finished ? 1e9 - e.finishOrder : lapBase * L + s;
      if (e.retired) e.progress = -1e9 + e.progress * 1e-3;
    }
    const sorted = this.entries.slice().sort((a, b) => b.progress - a.progress);
    sorted.forEach((e, k) => { e.position = k + 1; });
    this.order = sorted;
    // aradaki farklar (saniye)
    for (let k = 0; k < sorted.length; k++) {
      const e = sorted[k];
      const ah = sorted[k - 1];
      e.ahead = ah || null;
      if (ah && !ah.finished) {
        const dist = ah.progress - e.progress;
        e.gapAhead = dist / Math.max(20, e.car.u);
      } else e.gapAhead = null;
      const bh = sorted[k + 1];
      e.gapBehind = bh ? (e.progress - bh.progress) / Math.max(20, bh.car.u) : null;
      // mavi bayrak
      if (e.ai) e.ai.blue = false;
    }
    // mavi bayrak: tur bindirilecek araç
    for (const e of sorted) {
      if (!e.ai || !this.isRace) continue;
      for (const o of sorted) {
        if (o === e || o.progress - e.progress < L * 0.7) continue;
        let g = e.car.s - o.car.s; if (g < 0) g += L;
        if (g < 70) { e.ai.blue = true; break; }
      }
    }
    const pl = this.player;
    if (pl) {
      let blue = false;
      for (const o of sorted) { if (o.progress - pl.progress > L * 0.7) { let g = pl.car.s - o.car.s; if (g < 0) g += L; if (g < 70) blue = true; } }
      if (blue && !this.flags.blue) this.emit('flag', 'Mavi bayrak: arkadan gelen lider araca yol ver.', {}, true);
      this.flags.blue = blue;
    }
    // pozisyon değişim telsizi
    if (pl && this.isRace && this.state === 'racing') {
      if (this.lastPlayerPos && pl.position < this.lastPlayerPos && this.time - (this.lastPosMsg || 0) > 6) {
        this.lastPosMsg = this.time;
        this.emit('radio', `Harika geçiş, şimdi ${pl.position}. sıradayız.`, {}, true);
      }
      this.lastPlayerPos = pl.position;
    }
    // AI pit kutusu durma
    for (const e of this.entries) {
      const ai = e.ai || e.autoPilot;
      if (!ai || !ai.pitPhase) continue;
      const car = e.car;
      if (ai.pitPhase === 'lane' && e.pitRequest?.driveThrough) { ai.stopTarget = null; }
      if (ai.pitPhase === 'lane' && ai.stopTarget != null && !e.pitService && Math.abs(ai.wrapDs(car.s, ai.stopTarget)) < 3 && car.u < 0.8) {
        ai.pitPhase = 'stop';
        this.beginPitService(e);
      }
      if (ai.pitPhase === 'exit' || (ai.pitPhase === 'lane' && e.pitRequest?.driveThrough)) {
        const t = this.track;
        if (t.pitOffset[car.ti] < 0.05 && ai.wrapDs(t.pit.sOut, car.s) > 0 && ai.wrapDs(t.pit.sOut, car.s) < 300) {
          if (e.pitRequest?.driveThrough) { e.pendingDT = Math.max(0, e.pendingDT - 1); e.pitRequest = null; if (e.isPlayer) this.emit('penalty', 'Geçiş cezası tamamlandı.', {}, true); }
          ai.pitPhase = null; car.pitLimiter = false;
          if (e.autoPilot) e.autoPilot = null;
        }
      }
    }
  }

  updateFlags(dt) {
    const t = this.track;
    this.flags.yellow.clear();
    let crashed = null;
    for (const e of this.entries) {
      const car = e.car;
      const stopped = car.u < 3 && !car.inPitLane && this.state === 'racing' && !e.pitService && e.startedLap;
      if (stopped || car.spinning || car.retired) {
        const sec = car.s < t.sectors[0] ? 0 : car.s < t.sectors[1] ? 1 : 2;
        this.flags.yellow.add(sec);
      }
      if (car.retired && !e.retired) {
        e.retired = true;
        if (e.isPlayer) this.emit('radio', 'Aracı kaybettik… Motoru kapat. Üzgünüm.', {}, true);
        else this.emit('info', `${e.driver.name} yarış dışı kaldı.`, {}, true);
        crashed = e;
      }
    }
    // Güvenlik aracı / VSC
    if (crashed && this.isRace && this.settings.safetyCar && this.state === 'racing' && !this.flags.sc && !this.flags.vsc) {
      const onTrack = Math.abs(crashed.car.d) < t.halfW[crashed.car.ti] + 2 || t.street;
      for (const e of this.entries) { e.scOver = 0; e.scWarned = false; e.scPenalized = false; }
      if (onTrack) { this.flags.sc = true; this.scTimer = 75; this.emit('radio', 'Güvenlik aracı piste çıktı. Geçiş yok, farkı koru.', {}, true); }
      else { this.flags.vsc = true; this.vscTimer = 35; this.emit('radio', 'Sanal güvenlik aracı (VSC). Delta süresine uy.', {}, true); }
    }
    if (this.flags.sc) { this.scTimer -= dt; if (this.scTimer <= 0) { this.flags.sc = false; this.emit('radio', 'Güvenlik aracı bu tur pite giriyor. Yeniden başlangıca hazırlan!', {}, true); } }
    if (this.flags.vsc) { this.vscTimer -= dt; if (this.vscTimer <= 0) { this.flags.vsc = false; this.emit('radio', 'VSC sona erdi, yeşil bayrak!', {}, true); } }
    // oyuncu SC/VSC sırasında hız/sollama denetimi
    const pl = this.player;
    if (pl && (this.flags.sc || this.flags.vsc) && !pl.car.inPitLane) {
      const limit = (this.flags.sc ? 50 : 42);
      if (pl.car.u > limit + 3) {
        pl.scOver = (pl.scOver || 0) + dt;
        if (pl.scOver > 2 && !pl.scWarned) { pl.scWarned = true; this.emit('flag', `Yavaşla! ${this.flags.sc ? 'Güvenlik aracı' : 'VSC'} sınırı ${Math.round(limit * 3.6)} km/s.`, {}, true); }
        if (pl.scOver > 10 && !pl.scPenalized) { pl.scPenalized = true; pl.penalties += 5; this.emit('penalty', 'Güvenlik aracı/VSC deltasını ihlal ettin: 5 saniye ceza.', {}, true); }
      }
    }
  }

  updateWeather(dt) {
    const w = this.weather;
    const frac = this.isRace ? clamp(this.raceTime / Math.max(60, this.estimatedRaceTime()), 0, 1) : 0;
    const target = frac < w.changeAt ? w.r0 : w.r1;
    w.rainNow += clamp(target - w.rainNow, -dt / 120, dt / 120);
    if (w.r0 === 0 && w.r1 > 0 && frac > w.changeAt - 0.12 && frac < w.changeAt && !w.warned) { w.warned = true; this.emit('radio', 'Yağmurun beş dakika içerisinde başlamasını bekliyoruz.', {}, true); }
    // ıslaklık: yağmur artırır, yağmur yoksa araçlar kurutur
    if (w.rainNow > 0.02) this.wet = clamp(this.wet + (w.rainNow * 1.05 - this.wet) * dt / 50, 0, 1);
    else this.wet = clamp(this.wet - dt / (this.entries.length > 5 ? 160 : 260), 0, 1);
    this.trackTemp = 34 - this.weather.clouds * 10 - this.wet * 12;
    for (const e of this.entries) { e.car.trackTemp = this.trackTemp; e.car.airTemp = 24 - this.weather.clouds * 4; }
  }

  checkFinish() {
    const L = this.track.L, laps = this.settings.laps;
    const leader = this.order?.[0];
    for (const e of this.entries) {
      if (e.finished || e.retired) continue;
      const done = e.startedLap && e.lap > laps;
      const leaderDone = this.anyFinished;
      if (done || (leaderDone && e.startedLap && e.prevLapCount !== undefined && e.lap > e.prevLapCount)) {
        e.finished = true; e.finishTime = this.raceTime + e.penalties; e.finishOrder = (this.finishCount = (this.finishCount || 0) + 1);
        if (!this.anyFinished) { this.anyFinished = true; for (const o of this.entries) o.prevLapCount = o.lap; }
        if (e.isPlayer) {
          const pos = this.positionAfterPenalties(e);
          this.emit('radio', pos === 1 ? 'Yarışı kazandık! Muhteşem bir sürüş!' : `Damalı bayrak! ${pos}. sırada bitirdin. İyi iş.`, {}, true);
        }
      }
    }
    const active = this.entries.filter(e => !e.retired);
    if (active.length && active.every(e => e.finished)) this.finish();
    // oyuncu bitirdiyse ve diğerleri çok geride kalırsa: 60 sn sonra bitir
    if (this.player?.finished) { this.afterFinish = (this.afterFinish || 0) + PHYS_DT; if (this.afterFinish > 45) this.finish(); }
  }

  positionAfterPenalties(e) {
    const res = this.classify();
    return res.findIndex(r => r.id === e.id) + 1;
  }

  classify() {
    const L = this.track.L;
    const rows = this.entries.map(e => {
      const lapsDone = e.finished ? this.settings.laps : Math.max(0, e.lap - 1);
      return { id: e.id, name: e.driver.name, short: e.driver.short, number: e.driver.number, team: e.team.id, teamName: e.team.name, laps: lapsDone, progress: e.progress, time: e.finished ? e.finishTime : null, retired: e.retired, penalties: e.penalties + e.pendingDT * 20, best: e.bestLap, pits: e.pitStops, isPlayer: e.isPlayer, compounds: [...e.compoundsUsed] };
    });
    // iki farklı kuru lastik kuralı (yağmursuz, >= %25 yarış)
    const ratio = this.settings.laps / Math.max(1, this.track.def.laps);
    for (const r of rows) {
      const dry = r.compounds.filter(c => c === 'S' || c === 'M' || c === 'H');
      const usedWet = r.compounds.some(c => c === 'I' || c === 'W');
      if (this.settings.session === 'race' && ratio >= 0.25 && !usedWet && new Set(dry).size < 2 && !r.retired) r.penalties += 30;
      if (r.time != null) r.time += r.penalties - (this.entries.find(e => e.id === r.id).penalties);
    }
    rows.sort((a, b) => {
      if (a.retired !== b.retired) return a.retired ? 1 : -1;
      if (a.laps !== b.laps) return b.laps - a.laps;
      if (a.time != null && b.time != null) return a.time - b.time;
      if (a.time != null) return -1; if (b.time != null) return 1;
      return b.progress - a.progress;
    });
    const pts = this.settings.session === 'sprint' ? [8, 7, 6, 5, 4, 3, 2, 1] : [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
    rows.forEach((r, k) => { r.pos = k + 1; r.points = r.retired ? 0 : (pts[k] || 0); });
    return rows;
  }

  finish() {
    if (this.state === 'finished') return;
    this.state = 'finished';
    this.results = this.classify();
    this.emit('finish', 'Oturum sona erdi.', {}, false);
  }

  // Sıralama turları için AI zamanları (simüle): hız profili integrali
  simulatedLapTime(e) {
    const t = this.track;
    const car = new CarPhysics(t, { perf: e.team.performance });
    car.newTyres('S');
    car.tyreTemp = [95, 95, 95, 95];
    const prof = buildSpeedProfile(t, { mu: 1.86 * 0.88, ClA: car.ClA_corner, mass: 800 });
    let time = 0;
    for (let i = 0; i < t.N; i++) time += t.ds / Math.max(5, prof[i]);
    const ai = new AIDriver(car, e.driver, t, { difficulty: this.settings.difficulty, profile: prof });
    const q = (e.driver.skills.quali - 0.9) * 0.04;
    return time * 1.035 / Math.max(0.6, ai.pace + q) * (1 + (this.rng() - 0.5) * 0.006) * (1 + this.wet * 0.12);
  }
}
