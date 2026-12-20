// Oyun çalışma zamanı: sabit adımlı fizik döngüsü, HUD, pit/telsiz menüleri
import { Track } from './track.js';
import { RaceSession } from './race.js';
import { AIDriver, buildSpeedProfile } from './ai.js';
import { PHYS_DT, COMPOUNDS, REV_LIMIT } from './physics.js';
import { World, CAMERA_MODES, fmtTime } from './render/world.js';
import { RADIO_QUESTIONS, engineerAnswer } from './radio.js';

const $ = (s, r = document) => r.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const FLAG = (code) => code ? String.fromCodePoint(...[...code.toUpperCase()].map(c => 0x1F1E6 + c.charCodeAt(0) - 65)) : '';

export class Game {
  constructor(app, cfg) {
    this.app = app; this.cfg = cfg;
    this.renderer = app.renderer; this.input = app.input; this.audio = app.audio;
    this.settings = app.settings;
    this.paused = false; this.running = false;
    this.acc = 0; this.last = 0;
    this.hudTimer = 0; this.subQueue = []; this.subTimer = 0;
    this.straightToggle = true;
    this.timeScale = 1;
    this.qualiTimer = cfg.sessionSettings.timeLimit || 0;
  }

  async start() {
    const cfg = this.cfg;
    this.app.loading('Pist geometrisi oluşturuluyor…');
    await new Promise(r => setTimeout(r, 20));
    this.track = cfg.track || new Track(cfg.circuitDef);
    this.app.loading('Araçlar ve rakipler hazırlanıyor…');
    await new Promise(r => setTimeout(r, 10));
    const st = Object.assign({}, cfg.sessionSettings);
    this.session = new RaceSession({ track: this.track, teams: this.app.data.teams, drivers: this.app.data.drivers, settings: st });
    this.player = this.session.player;
    this.app.loading('3B sahne kuruluyor…');
    await new Promise(r => setTimeout(r, 10));
    this.world = new World(this.renderer, { track: this.track, session: this.session, settings: this.settings, teams: this.app.data.teams, round: cfg.round });
    await this.world.loadCars(this.app.data.manifest);
    this.playerProfile = buildSpeedProfile(this.track, { mu: 1.86 * 0.88 * (this.session.wet > 0.3 ? 0.7 : 1), ClA: this.player.car.ClA_corner, mass: this.player.car.mass });
    this.world.setRacingLine(this.playerProfile, this.settings.assists.racingLine && this.session.settings.mode !== 'pro');
    this.onResize();
    this.buildHud();
    this.app.loading(null);
    this.app.show('hud');
    this.running = true;
    this.last = performance.now();
    this.audio.init();
    if (this.session.isRace) {
      this.toast(`${cfg.title || this.track.name} — ${this.session.settings.laps} tur`, 3);
      this.lightsDelay = 2.5;
    } else this.toast(cfg.title || 'Oturum başladı', 3);
    this.renderer.setAnimationLoop(() => this.frame());
    this._resize = () => this.onResize();
    window.addEventListener('resize', this._resize);
  }

  stop() {
    this.running = false;
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('resize', this._resize);
    this.audio.update(this.player.car, [], { x: 0, z: 0 }, true, 0);
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    // sahneyi serbest bırak
    this.world.scene.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => { for (const k in m) if (m[k]?.isTexture) m[k].dispose(); m.dispose(); }); } });
    this.renderer.renderLists.dispose();
  }

  onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.world?.resize(w, h);
  }

  // ---------- Ana döngü ----------
  frame() {
    if (!this.running) return;
    const now = performance.now();
    let dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const s = this.session, e = this.player, car = e.car;
    const inp = this.input.poll(dt, this.settings.assists);
    this.handleKeys();
    if (!this.paused) {
      if (this.lightsDelay != null) { this.lightsDelay -= dt; if (this.lightsDelay <= 0) { this.lightsDelay = null; s.startLights(); } }
      // oyuncu girdisi
      const pin = { ...inp };
      pin.straightMode = this.settings.assists.autoAero ? true : this.straightToggle;
      // otomatik pit girişi (pit isteği varsa)
      this.autoPitEntry();
      let steps = 0;
      this.acc += dt * this.timeScale;
      while (this.acc >= PHYS_DT && steps < 40) {
        s.step(PHYS_DT, pin);
        pin.shiftUp = pin.shiftDown = false;
        this.acc -= PHYS_DT; steps++;
      }
      if (steps >= 40) this.acc = 0;
      this.qualiTick(dt);
      this.processEvents();
      if (car.wallHit > 0.35 && !this._thud) { this._thud = true; this.audio.thud(car.lastImpact || 10); } else if (car.wallHit < 0.1) this._thud = false;
      if (s.state === 'finished' && !this.finishShown) { this.finishShown = true; setTimeout(() => this.showResults(), 2500); }
    }
    const target = this.world.cars.find(c => c.entry === (this.spectate || e)) || this.world.playerCar;
    this.world.render(dt, target);
    this.hudTimer -= dt;
    this.updateHudFast(dt);
    if (this.hudTimer <= 0) { this.hudTimer = 0.2; this.updateHudSlow(); }
    this.updateSubtitles(dt);
    const others = this.world.cars.filter(c => c.entry !== e).map(c => c.entry.car);
    this.audio.update(car, others, this.world.camera.position, this.paused || s.state === 'finished' && !e.finished, s.weather.rainNow);
    this.input.clearEdges();
  }

  autoPitEntry() {
    const e = this.player, s = this.session, t = this.track;
    // planlanan strateji: belirlenen turda otomatik pit isteği
    const plan = s.settings.plannedStopLap;
    if (plan && s.isRace && !this.planDone && e.lap === plan && !e.pitRequest && s.state === 'racing') {
      this.planDone = true;
      const comp = s.wet > 0.3 ? (s.wet > 0.62 ? 'W' : 'I') : s.settings.plannedCompound;
      this.pitChoice = comp;
      s.requestPit(e, comp, e.car.damage.frontWing > 0.3);
    }
    if (!e.pitRequest || e.autoPilot || e.pitService) return;
    const toEntry = t.wrapS(t.pit.sIn - e.car.s);
    if (toEntry < 260 && toEntry > 20) {
      const ap = new AIDriver(e.car, e.driver, t, { difficulty: 100, rng: s.rng });
      ap.updateProfile(true);
      ap.pitPhase = 'entry';
      ap.stopTarget = e.pitRequest.driveThrough ? null : t.pit.boxes[e.boxIndex % t.pit.boxes.length].s;
      e.autoPilot = ap;
      this.toast('Pit yolu: otomatik sürüş', 2.5);
    }
  }

  handleKeys() {
    const I = this.input, e = this.player, car = e.car;
    if (I.took('Escape') || I.took('touch:pause')) { this.togglePause(); return; }
    if (this.paused) return;
    if (I.took('KeyC') || I.took('touch:cam')) { const n = this.world.cycleCam(1); this.settings.camMode = this.world.camMode; this.toast(`Kamera: ${n}`, 1.2); }
    if (I.took('KeyV')) { const n = this.world.cycleCam(-1); this.toast(`Kamera: ${n}`, 1.2); }
    if (I.took('KeyF') || I.took('touch:aero')) {
      if (this.settings.assists.autoAero) { this.settings.assists.autoAero = false; this.straightToggle = false; this.toast('Aktif aero: manuel (F ile Düz Mod)', 2); }
      else { this.straightToggle = !this.straightToggle; this.toast(this.straightToggle ? 'Düz Mod istendi' : 'Viraj Modu', 1.2); }
    }
    if (I.took('KeyO') || I.took('touch:ot')) {
      if (car.overtakeReady && car.overtakeEnergy > 0) { car.overtakeMode = true; car.overtakeReady = false; this.toast('OVERTAKE MODE AKTİF', 1.5); this.audio.beep(1200, 0.2); }
      else this.toast('Overtake Mode hazır değil (öndekiyle fark < 1 sn gerekli)', 1.6);
    }
    if (I.took('KeyL') || I.took('touch:lim')) { car.pitLimiter = !car.pitLimiter; this.toast(car.pitLimiter ? 'Pit hız sınırlayıcı AÇIK' : 'Pit hız sınırlayıcı KAPALI', 1.2); }
    if (I.took('KeyP') || I.took('touch:pit')) this.togglePitMenu();
    if (I.took('KeyR') || I.took('touch:radio')) this.toggleRadioMenu();
    if (I.took('KeyB')) { car.setup.brakeBias = clamp(car.setup.brakeBias - 0.005, 0.5, 0.65); this.toast(`Fren dengesi %${(car.setup.brakeBias * 100).toFixed(1)}`, 1); }
    if (I.took('KeyN')) { car.setup.brakeBias = clamp(car.setup.brakeBias + 0.005, 0.5, 0.65); this.toast(`Fren dengesi %${(car.setup.brakeBias * 100).toFixed(1)}`, 1); }
    if (I.took('KeyM')) {
      const modes = ['balanced', 'attack', 'harvest'], names = { balanced: 'Dengeli', attack: 'Atak', harvest: 'Şarj' };
      car.setup.deploy = modes[(modes.indexOf(car.setup.deploy) + 1) % 3];
      this.toast(`Enerji modu: ${names[car.setup.deploy]}`, 1.2);
    }
    if (I.took('KeyT') && this.session.state === 'finished') this.showResults();
    // izleyici modu (bittiyse / emekliyse): sonraki araç
    if (I.took('BracketRight')) { const es = this.session.order || this.session.entries; const k = es.indexOf(this.spectate || e); this.spectate = es[(k + 1) % es.length]; }
    if (I.took('BracketLeft')) this.spectate = null;
    if (I.took('Digit1')) this.timeScale = 1;
    if (I.took('Digit2') && !this.session.isRace) this.timeScale = 1;
  }

  // ---------- Sıralama zaman sınırı ----------
  qualiTick(dt) {
    if (!this.qualiTimer || this.session.state !== 'racing') return;
    if (this.qualiTimer > 0) {
      this.qualiTimer -= dt;
      if (this.qualiTimer <= 0) {
        this.qualiTimer = -1;
        const e = this.player;
        if (e.startedLap && !e.car.inPitLane) { this.lastLapAllowed = e.lap; this.emitRadio('Damalı bayrak çıktı, bu son turun. Bitir!'); }
        else this.endSession();
      }
    } else if (this.lastLapAllowed != null && this.player.lap > this.lastLapAllowed) this.endSession();
  }

  endSession() {
    if (this.session.state === 'finished') return;
    this.session.finish();
  }

  // ---------- Telsiz / olaylar ----------
  processEvents() {
    const ev = this.session.events;
    while (ev.length) {
      const m = ev.shift();
      if (!m.forPlayer) continue;
      if (m.type === 'lights' || m.type === 'start') { this.toast(m.text, 1.8); if (m.type === 'start') this.audio.beep(1600, 0.25); continue; }
      if (m.type === 'flag' || m.type === 'penalty' || m.type === 'info') { this.toast(m.text, 3, m.type); continue; }
      this.emitRadio(m.text);
    }
    // ışık bip sesi
    if (this.session.state === 'lights' && this.session.lights !== this._lastLights) { this._lastLights = this.session.lights; if (this.session.lights) this.audio.beep(600, 0.12, 0.15); }
  }

  emitRadio(text) {
    this.subQueue.push(text);
  }

  updateSubtitles(dt) {
    const box = $('#radio-sub');
    this.subTimer -= dt;
    if (this.subTimer <= 0 && this.subQueue.length) {
      const text = this.subQueue.shift();
      this.subTimer = 2.5 + text.length * 0.045;
      if (this.settings.subtitles) { box.querySelector('p').textContent = text; box.classList.add('on'); }
      this.audio.radio(text, this.settings.voice);
    } else if (this.subTimer <= 0) box.classList.remove('on');
  }

  toast(text, dur = 2, kind = '') {
    const el = $('#toast');
    el.textContent = text; el.className = 'on ' + kind;
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => { el.className = ''; }, dur * 1000);
  }

  // ---------- Menüler ----------
  togglePause(force) {
    this.paused = force ?? !this.paused;
    $('#pause').hidden = !this.paused;
    if (this.paused) { $('#pitmenu').hidden = true; $('#radiomenu').hidden = true; this.renderPauseCams(); }
  }

  renderPauseCams() {
    const wrap = $('#pause-cams');
    wrap.innerHTML = '';
    for (const m of CAMERA_MODES) {
      const b = document.createElement('button'); b.textContent = m.name; b.className = this.world.camMode === m.id ? 'sel' : '';
      b.onclick = () => { this.world.setCamMode(m.id); this.settings.camMode = m.id; this.renderPauseCams(); };
      wrap.appendChild(b);
    }
  }

  togglePitMenu() {
    const pm = $('#pitmenu');
    if (!pm.hidden) { pm.hidden = true; return; }
    $('#radiomenu').hidden = true;
    const e = this.player, car = e.car, s = this.session;
    const lapsLeft = s.isRace ? s.settings.laps - e.lap + 1 : 0;
    // tur başına aşınma: ölçülmüşse gerçek değer, yoksa model tahmini (S lastik ≈ 0,0032/km)
    const measured = car.tyreLaps >= 1 ? Math.max(...car.tyreWear) / car.tyreLaps / COMPOUNDS[car.compound].wear : null;
    const perWearUnit = measured ?? 0.0032 * (this.track.L / 1000) * car.wearScale;
    const list = $('#pit-compounds'); list.innerHTML = '';
    for (const [id, c] of Object.entries(COMPOUNDS)) {
      const life = Math.max(1, Math.floor(0.72 / Math.max(1e-4, perWearUnit * c.wear)));
      const b = document.createElement('button');
      b.className = 'compound' + ((this.pitChoice || (s.wet > 0.3 ? 'I' : car.compound === 'M' ? 'H' : 'M')) === id ? ' sel' : '');
      b.innerHTML = `<i style="border-color:${c.color}">${id}</i><span>${c.name}</span><small>~${life} tur${lapsLeft && life >= lapsLeft ? ' ✓' : ''}</small>`;
      b.onclick = () => { this.pitChoice = id; list.querySelectorAll('button').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); };
      list.appendChild(b);
    }
    this.pitChoice = this.pitChoice || (s.wet > 0.3 ? 'I' : car.compound === 'M' ? 'H' : 'M');
    $('#pit-wing').checked = car.damage.frontWing > 0.3;
    $('#pit-status').textContent = e.pitRequest ? `Pit isteği aktif: ${COMPOUNDS[e.pitRequest.compound]?.name || ''}` : (e.pendingDT ? 'Bekleyen geçiş cezası var.' : '');
    $('#pit-dt').hidden = !e.pendingDT;
    pm.hidden = false;
  }

  confirmPit(kind) {
    const e = this.player;
    if (kind === 'cancel') { e.pitRequest = null; this.emitRadio('Anlaşıldı, pit iptal. Dışarıda kal.'); }
    else if (kind === 'dt') { e.pitRequest = { driveThrough: true }; this.emitRadio('Geçiş cezasını bu tur kullanıyoruz.'); }
    else this.session.requestPit(e, this.pitChoice, $('#pit-wing').checked);
    $('#pitmenu').hidden = true;
  }

  toggleRadioMenu() {
    const rm = $('#radiomenu');
    if (!rm.hidden) { rm.hidden = true; return; }
    $('#pitmenu').hidden = true;
    const list = $('#radio-qs'); list.innerHTML = '';
    for (const q of RADIO_QUESTIONS) {
      const b = document.createElement('button'); b.textContent = q.label;
      b.onclick = () => { rm.hidden = true; this.emitRadio(engineerAnswer(q.id, this.session, this.player, this.cfg.championship)); };
      list.appendChild(b);
    }
    rm.hidden = false;
  }

  // ---------- HUD ----------
  buildHud() {
    const leds = $('#rpm-leds'); leds.innerHTML = '';
    for (let k = 0; k < 15; k++) { const i = document.createElement('i'); i.className = k < 5 ? 'g' : k < 10 ? 'r' : 'b'; leds.appendChild(i); }
    this.ledEls = [...leds.children];
    // minimap: pist çizgisi
    const mm = $('#minimap'); const g = mm.getContext('2d');
    const t = this.track;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < t.N; i++) { minX = Math.min(minX, t.x[i]); maxX = Math.max(maxX, t.x[i]); minZ = Math.min(minZ, t.z[i]); maxZ = Math.max(maxZ, t.z[i]); }
    const W = mm.width, H = mm.height, pad = 10;
    const sc = Math.min((W - 2 * pad) / (maxX - minX), (H - 2 * pad) / (maxZ - minZ));
    this.mapTf = (x, z) => [pad + (x - minX) * sc + ((W - 2 * pad) - (maxX - minX) * sc) / 2, pad + (z - minZ) * sc + ((H - 2 * pad) - (maxZ - minZ) * sc) / 2];
    const bg = document.createElement('canvas'); bg.width = W; bg.height = H;
    const bgc = bg.getContext('2d');
    bgc.lineWidth = 5; bgc.strokeStyle = 'rgba(255,255,255,0.85)'; bgc.lineJoin = 'round';
    bgc.beginPath();
    for (let i = 0; i <= t.N; i += 2) { const [px, py] = this.mapTf(t.x[i % t.N], t.z[i % t.N]); i ? bgc.lineTo(px, py) : bgc.moveTo(px, py); }
    bgc.closePath(); bgc.stroke();
    // pit yolu
    bgc.lineWidth = 2; bgc.strokeStyle = 'rgba(120,180,255,0.7)'; bgc.beginPath();
    let on = false;
    for (let i = 0; i < t.N; i += 2) {
      if (t.pitOffset[i] > 0.5) { const f = t.frameAt(i * t.ds, t.pit.laneD); const [px, py] = this.mapTf(f.x, f.z); on ? bgc.lineTo(px, py) : bgc.moveTo(px, py); on = true; } else on = false;
    }
    bgc.stroke();
    // başlangıç çizgisi
    const [sx, sy] = this.mapTf(t.x[0], t.z[0]); bgc.fillStyle = '#fff'; bgc.fillRect(sx - 3, sy - 3, 6, 6);
    this.mapBg = bg;
    $('#hud-track').textContent = this.track.name;
    $('#touch').hidden = !(this.app.isTouch || this.settings.forceTouch);
  }

  updateHudFast() {
    const e = this.spectate || this.player, car = e.car, s = this.session;
    $('#spd').textContent = Math.max(0, Math.round(car.kph));
    $('#gear').textContent = car.u < -0.5 ? 'R' : car.gear;
    const frac = (car.rpm - 9000) / (REV_LIMIT - 9000);
    const n = Math.round(frac * 15);
    const flash = car.rpm > REV_LIMIT - 300 && (performance.now() / 80 | 0) % 2;
    this.ledEls.forEach((el, k) => el.classList.toggle('on', flash ? true : k < n));
    $('#rpm-leds').classList.toggle('flash', !!flash);
    const soc = car.battery / car.batteryMax;
    $('#bat-fill').style.width = `${soc * 100}%`;
    $('#bat-txt').textContent = `${Math.round(soc * 100)}%`;
    $('#bat-fill').className = car.kPower < -1000 ? 'harv' : car.boost ? 'boost' : '';
    $('#thr').style.height = `${car.throttle * 100}%`;
    $('#brk').style.height = `${car.brake * 100}%`;
    const aero = $('#aero');
    aero.textContent = car.aeroMode === 'straight' ? 'DÜZ MOD' : 'VİRAJ MODU';
    aero.className = car.aeroMode === 'straight' ? 'on' : (this.track.inZone(car.s, this.track.aeroZones) ? 'avail' : '');
    const ot = $('#ot');
    ot.className = car.overtakeMode ? 'on' : car.overtakeReady ? 'avail' : '';
    ot.textContent = car.overtakeMode ? `OVERTAKE ${Math.round(car.overtakeEnergy / 1e4) / 100} MJ` : car.overtakeReady ? 'OVERTAKE HAZIR (O)' : 'OVERTAKE';
    $('#boost').className = car.boost ? 'on' : '';
    $('#lim').hidden = !car.pitLimiter;
    // fren uyarısı (yarış çizgisi yardımı)
    if (this.settings.assists.racingLine && s.settings.mode !== 'pro' && !car.inPitLane) {
      const t = this.track, prof = this.playerProfile;
      const ahead = prof[t.idx(car.s + Math.max(10, car.u * 0.9))];
      $('#brake-hint').classList.toggle('on', car.u > ahead + 6);
    } else $('#brake-hint').classList.remove('on');
    // zamanlama
    const lt = s.state === 'racing' && e.startedLap ? s.raceTime - e.lapStart : 0;
    $('#t-cur').textContent = fmtTime(lt);
    $('#t-cur').classList.toggle('invalid', !e.lapValid);
    // minimap
    const mm = $('#minimap'), g = mm.getContext('2d');
    g.clearRect(0, 0, mm.width, mm.height);
    g.drawImage(this.mapBg, 0, 0);
    for (const o of s.entries) {
      if (o.retired) continue;
      const [px, py] = this.mapTf(o.car.x, o.car.z);
      g.fillStyle = o.team.colors.primary;
      g.beginPath(); g.arc(px, py, o === e ? 6 : 4, 0, 6.3); g.fill();
      if (o === e) { g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke(); }
    }
    // ışıklar
    const L = $('#lights');
    if (s.state === 'lights' || (this.lightsDelay != null)) {
      L.hidden = false;
      [...L.children].forEach((d, k) => d.classList.toggle('on', s.state === 'lights' && k < s.lights));
    } else L.hidden = true;
  }

  updateHudSlow() {
    const e = this.spectate || this.player, car = e.car, s = this.session;
    const isRace = s.isRace;
    $('#lap').textContent = isRace ? `TUR ${clamp(e.lap, 1, s.settings.laps)}/${s.settings.laps}` : (s.settings.session === 'quali' ? (this.qualiTimer > 0 ? `KALAN ${fmtClock(this.qualiTimer)}` : 'SON TUR') : 'ANTRENMAN');
    $('#pos').textContent = isRace ? `P${e.position}` : '';
    $('#t-last').textContent = fmtTime(e.lastLap);
    $('#t-best').textContent = fmtTime(e.bestLap);
    const sects = $('#sectors').children;
    for (let k = 0; k < 3; k++) {
      const v = e.sectors[k];
      const cur = k === e.sector;
      sects[k].className = v == null ? '' : v <= s.sectorBest[k] + 1e-6 ? 'purple' : v <= e.bestSectors[k] + 1e-6 ? 'green' : 'yellow';
      if (cur && e.sector > 0) sects[k].className += ' cur';
    }
    // delta (en iyi tura göre, mesafe oranıyla)
    const lt = s.state === 'racing' && e.startedLap ? s.raceTime - e.lapStart : 0;
    if (e.bestLap && lt > 2) {
      const d = lt - e.bestLap * (car.s / this.track.L);
      const el = $('#t-delta'); el.textContent = (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(2); el.className = d > 0 ? 'neg' : 'pos';
    } else $('#t-delta').textContent = '';
    // lastikler
    const c = COMPOUNDS[car.compound];
    $('#tyre-comp').textContent = c.name; $('#tyre-comp').style.color = c.color;
    $('#tyre-laps').textContent = `${car.tyreLaps} tur`;
    const tw = $('#tyres').children;
    for (let k = 0; k < 4; k++) {
      const T = car.tyreTemp[k];
      const col = T < c.tMin - 5 ? '#3a8cff' : T > c.tMax + 5 ? '#ff3b3b' : T > c.tMax ? '#ffa526' : '#2fdc6a';
      tw[k].style.background = col;
      tw[k].style.opacity = car.damage.puncture[k] ? 0.25 : 1;
      tw[k].textContent = `${Math.round((1 - car.tyreWear[k]) * 100)}`;
      tw[k].title = `${Math.round(T)}°C`;
    }
    $('#fuel').textContent = `${car.fuel.toFixed(1)} kg`;
    $('#bb').textContent = `FD ${(car.setup.brakeBias * 100).toFixed(1)}`;
    $('#ers').textContent = { balanced: 'DENGELİ', attack: 'ATAK', harvest: 'ŞARJ' }[car.setup.deploy];
    const dmg = car.damage;
    $('#dmg').hidden = !(dmg.frontWing > 0.1 || dmg.rearWing > 0.1 || dmg.floor > 0.1 || dmg.suspL > 0.1 || dmg.suspR > 0.1 || dmg.puncture.some(x => x));
    $('#dmg').textContent = `HASAR · Ön kanat ${Math.round(dmg.frontWing * 100)}% · Zemin ${Math.round(dmg.floor * 100)}%`;
    // pozisyon kulesi
    const tower = $('#tower');
    if (isRace) {
      const order = s.order || s.entries;
      const rows = [];
      const k0 = order.indexOf(e);
      const span = window.innerHeight < 500 ? 2 : 4;
      const show = order.length <= (span === 2 ? 8 : 12) ? order : order.filter((o, k) => k < 3 || Math.abs(k - k0) <= span);
      let prev = -1;
      for (const o of show) {
        const k = order.indexOf(o);
        if (prev >= 0 && k > prev + 1) rows.push('<li class="gap">···</li>');
        prev = k;
        const gap = s.state !== 'racing' && s.state !== 'finished' ? '' : k === 0 ? 'Lider' : o.retired ? 'DNF' : o.finished ? 'BİTTİ' : o.pitService || o.car.inPitLane ? 'PİT' : `+${(o.gapAhead ?? 0).toFixed(1)}`;
        rows.push(`<li class="${o === e ? 'me' : ''}"><b>${k + 1}</b><i style="background:${o.team.colors.primary}"></i><span>${o.driver.short}</span><em class="c-${o.car.compound}">${o.car.compound}</em><small>${gap}</small></li>`);
      }
      tower.innerHTML = rows.join('');
      tower.hidden = false;
    } else {
      // sıralama/antrenman: en iyi tur listesi
      const q = this.cfg.qualiBoard;
      if (q) {
        const rows = q(e.bestLap).map((r, k) => `<li class="${r.isPlayer ? 'me' : ''} ${r.out ? 'out' : ''}"><b>${k + 1}</b><i style="background:${r.color}"></i><span>${r.short}</span><small>${fmtTime(r.time)}</small></li>`);
        tower.innerHTML = rows.join(''); tower.hidden = false;
      } else tower.hidden = true;
    }
    // bayraklar
    const fl = $('#flag');
    const f = s.flags;
    const pSec = car.s < this.track.sectors[0] ? 0 : car.s < this.track.sectors[1] ? 1 : 2;
    let flag = '';
    if (f.sc) flag = '<span class="sc">GÜVENLİK ARACI · maks 180 km/s · geçiş yok</span>';
    else if (f.vsc) flag = '<span class="sc">VSC · maks 151 km/s</span>';
    else if (f.yellow.has(pSec) && s.state === 'racing') flag = '<span class="yellow">SARI BAYRAK</span>';
    else if (f.blue) flag = '<span class="blue">MAVİ BAYRAK</span>';
    else if (e.pendingDT) flag = '<span class="pen">GEÇİŞ CEZASI (P)</span>';
    if (e.penalties > 0 && isRace) flag += `<span class="pen">+${e.penalties} sn ceza</span>`;
    fl.innerHTML = flag;
    // hava
    const w = s.weather;
    $('#weather').textContent = `${w.rainNow > 0.5 ? '🌧️' : w.rainNow > 0.05 ? '🌦️' : w.clouds > 0.5 ? '☁️' : '☀️'} Pist ${Math.round(s.trackTemp ?? 30)}°C · Islaklık ${Math.round(s.wet * 100)}%`;
    $('#pit-req').hidden = !e.pitRequest;
    $('#pit-req').textContent = e.pitRequest?.driveThrough ? 'GEÇİŞ CEZASI: BU TUR PİT' : e.pitRequest ? `BOX: ${COMPOUNDS[e.pitRequest.compound]?.name}${e.pitRequest.wing ? ' + ön kanat' : ''}` : '';
    if (e.pitService) $('#pit-req').hidden = false, $('#pit-req').textContent = `PİT STOP ${e.pitService.t.toFixed(1)} sn — ${{ jackUp: 'kriko', wheelsOff: 'tekerlekler sökülüyor', wheelsOn: 'yeni lastikler', jackDown: 'indiriliyor', release: 'bırakış' }[e.pitService.phase] || ''}`;
    $('#spectate').hidden = !this.spectate;
    if (this.spectate) $('#spectate').textContent = `İzleniyor: ${this.spectate.driver.name} ( ] sonraki · [ geri dön )`;
  }

  showResults() {
    this.paused = true;
    const s = this.session;
    const res = s.results || s.classify();
    this.app.onSessionEnd(this, res);
  }
}

export function fmtClock(t) { const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, '0')}`; }
export { FLAG, fmtTime };
