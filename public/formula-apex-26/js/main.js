// Formula Apex 26 — uygulama: menüler, oturum akışları, şampiyona
import * as THREE from 'three';
import { loadBaseData, loadCircuit, loadSettings, saveSettings, loadChampionship, saveChampionship, clearChampionship, loadRecords, saveRecord, loadValidationReport } from './data.js';
import { Input, KEY_HELP } from './input.js';
import { Audio } from './audio.js';
import { Game, fmtClock } from './game.js';
import { fmtTime } from './render/world.js';
import { WEATHER_PRESETS, mulberry32 } from './race.js';
import { COMPOUNDS } from './physics.js';
import { Track } from './track.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const flag = (code) => code ? String.fromCodePoint(...[...code.toUpperCase()].map(c => 0x1F1E6 + c.charCodeAt(0) - 65)) : '';
const NAT = { GB: 'Birleşik Krallık', AU: 'Avustralya', IT: 'İtalya', MC: 'Monako', NL: 'Hollanda', FR: 'Fransa', ES: 'İspanya', CA: 'Kanada', TH: 'Tayland', NZ: 'Yeni Zelanda', DE: 'Almanya', BR: 'Brezilya', MX: 'Meksika', FI: 'Finlandiya', AR: 'Arjantin' };

// Yaklaşık aşınma (S lastik, km başına): fizik modelinden ölçülen değer
const WEAR_PER_KM = 0.0032;

class App {
  async init() {
    this.isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    document.body.classList.toggle('touch', this.isTouch);
    this.settings = loadSettings();
    this.settings.quality = this.settings.quality || 'auto';
    this.input = new Input();
    this.input.sensitivity = this.settings.sensitivity;
    this.input.bindTouch($('#touch'));
    this.audio = new Audio();
    this.audio.volumes = this.settings.volumes;
    this.createRenderer();
    try { this.data = await loadBaseData(); }
    catch (e) { this.loading('Veri yüklenemedi: ' + e.message); return; }
    this.circuitDefs = {};
    this.bindMenus();
    this.bindSettings();
    this.bindHudButtons();
    this.loading(null);
    this.show('menu');
    this.history = ['menu'];
  }

  effectiveQuality() {
    if (this.settings.quality !== 'auto') return this.settings.quality;
    const mem = navigator.deviceMemory || 4, cores = navigator.hardwareConcurrency || 4;
    if (this.isTouch) return mem >= 6 && cores >= 8 ? 'medium' : 'low';
    return cores >= 8 ? 'high' : 'medium';
  }

  createRenderer() {
    const q = this.effectiveQuality();
    const r = new THREE.WebGLRenderer({ canvas: $('#view'), antialias: q !== 'low', powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(window.devicePixelRatio, q === 'high' ? 2 : q === 'medium' ? 1.5 : 1));
    r.setSize(window.innerWidth, window.innerHeight);
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.shadowMap.enabled = q !== 'low';
    r.shadowMap.type = THREE.PCFShadowMap;
    this.renderer = r;
    this.settings._q = q;
    r.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.loading('Grafik bağlamı kayboldu. Sayfayı yenileyin veya grafik kalitesini düşürün.'); });
  }

  loading(text) {
    const el = $('#loading');
    if (text == null) { el.hidden = true; return; }
    el.hidden = false; el.querySelector('p').textContent = text;
  }

  show(id) {
    for (const s of $$('.screen')) if (s.id !== 'loading') s.hidden = s.id !== id;
    $('#hud').hidden = id !== 'hud';
    if (id !== 'hud' && id !== 'settings') this.current = id;
  }

  go(id) {
    if (id === 'back') { this.history.pop(); id = this.history.pop() || 'menu'; }
    if (this.game && id !== 'hud') { /* oyun sırasında ayarlar */ }
    this.history.push(id);
    switch (id) {
      case 'menu': this.history = ['menu']; this.show('menu'); break;
      case 'quick': this.openSetup('quick'); break;
      case 'trial': this.openSetup('trial'); break;
      case 'practice': this.openSetup('practice'); break;
      case 'weekend': this.openSetup('weekend'); break;
      case 'champ': this.openChampionship(); break;
      case 'garage': this.openGarage(); break;
      case 'settings': this.openSettings(); break;
      case 'controls': this.openControls(); break;
      case 'validation': this.openValidation(); break;
      case 'assets': this.openAssets(); break;
      case 'setup': this.show('setup'); break;
      case 'page': this.show('page'); break;
      default: this.show(id);
    }
  }

  bindMenus() {
    document.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-go]');
      if (!b) return;
      this.audio.init();
      if (this.game && b.dataset.go === 'back' && $('#settings').hidden === false && this.inGameSettings) {
        this.inGameSettings = false; this.show('hud'); this.game.togglePause(true); this.applyLiveSettings(); return;
      }
      this.go(b.dataset.go);
    });
    // Kurulum seçicileri
    const circ = $('#s-circuit');
    for (const r of this.data.calendar.rounds) {
      const o = document.createElement('option'); o.value = r.circuit; o.textContent = `${r.round}. ${r.gp}${r.sprint ? ' (sprint)' : ''}`; circ.appendChild(o);
    }
    circ.onchange = () => this.updateSetupInfo();
    const drv = $('#s-driver');
    for (const t of this.data.teamList) {
      const g = document.createElement('optgroup'); g.label = t.name;
      for (const d of this.data.drivers.filter(d => d.team === t.id)) { const o = document.createElement('option'); o.value = d.id; o.textContent = `#${d.number} ${d.name}`; g.appendChild(o); }
      drv.appendChild(g);
    }
    drv.value = this.settings.playerDriverId;
    drv.onchange = () => { this.settings.playerDriverId = drv.value; saveSettings(this.settings); this.updateSetupInfo(); };
    const w = $('#s-weather');
    for (const [k, p] of Object.entries(WEATHER_PRESETS)) { const o = document.createElement('option'); o.value = k; o.textContent = p.name; w.appendChild(o); }
    w.insertAdjacentHTML('beforeend', '<option value="random">Rastgele</option>');
    for (const id of ['s-laps', 's-compound', 's-weather']) $('#' + id).onchange = () => this.updateSetupInfo();
    $('#s-ai').oninput = () => { $('#s-ai-v').textContent = $('#s-ai').value; };
    $('#s-start').onclick = () => this.startFromSetup();
  }

  // ---------- Kurulum ----------
  openSetup(kind, opts = {}) {
    this.setupKind = kind; this.setupOpts = opts;
    const titles = { quick: 'Hızlı Yarış', trial: 'Zaman Denemesi', practice: 'Serbest Antrenman', weekend: 'Yarış Hafta Sonu', champ: 'Şampiyona — yeni sezon' };
    $('#setup-title').textContent = titles[kind];
    const race = kind === 'quick' || kind === 'weekend' || kind === 'champ';
    $('#row-laps').hidden = !race;
    $('#row-grid').hidden = kind !== 'quick';
    $('#row-ai').hidden = kind !== 'quick';
    $('#row-start').hidden = kind === 'champ' || kind === 'weekend';
    $('#row-qtime').hidden = !(kind === 'weekend' || kind === 'champ');
    $('#row-traffic').hidden = kind !== 'practice';
    $('#s-circuit').disabled = kind === 'champ';
    $('#s-circuit').closest('label').hidden = kind === 'champ';
    $('#s-start').textContent = kind === 'champ' ? 'Sezonu başlat' : kind === 'weekend' ? 'Hafta sonunu başlat' : 'Başla';
    this.show('setup');
    this.updateSetupInfo();
  }

  async getCircuit(id) {
    if (!this.circuitDefs[id]) this.circuitDefs[id] = await loadCircuit(id);
    return this.circuitDefs[id];
  }

  lapsFor(opt, def) {
    if (String(opt).startsWith('p')) return Math.max(1, Math.round(def.laps * Number(opt.slice(1)) / 100));
    return Number(opt);
  }

  tyreLife(compound, def, wearScale) {
    const c = COMPOUNDS[compound];
    const perLap = WEAR_PER_KM * c.wear * (def.lengthOfficial / 1000) * wearScale * (c.wet ? 1 : 1);
    return Math.max(1, Math.floor(0.72 / perLap));
  }

  wearScaleFor(laps, def) { return Math.min(4, Math.max(1, Math.sqrt(def.laps / Math.max(1, laps)))); }

  async updateSetupInfo() {
    const id = $('#s-circuit').value;
    const def = await this.getCircuit(id);
    const round = this.data.calendar.rounds.find(r => r.circuit === id);
    const rec = loadRecords()[id];
    $('#s-circuit-info').innerHTML = `<b>${esc(def.name)}</b> · ${(def.lengthOfficial / 1000).toFixed(3)} km · ${def.laps} tur (tam yarış)<br>${flag(round?.country)} ${esc(round?.gp || '')} · ${round?.date || ''}${round?.sprint ? ' · <b>Sprint hafta sonu</b>' : ''}${round?.night ? ' · Gece yarışı' : ''}${rec ? `<br>Zaman denemesi rekorun: <b>${fmtTime(rec.time)}</b>` : ''}${def.notes ? `<br><small>${esc(def.notes)}</small>` : ''}`;
    const d = this.data.drivers.find(x => x.id === $('#s-driver').value);
    const t = this.data.teams[d.team];
    $('#s-driver-info').innerHTML = `<span style="display:inline-block;width:10px;height:10px;background:${t.colors.primary};border-radius:2px"></span> <b>${esc(d.name)}</b> #${d.number} ${flag(d.nat)} · ${esc(t.officialName)} · Motor: ${esc(t.engine)}`;
    // strateji önerisi
    const race = this.setupKind === 'quick' || this.setupKind === 'weekend' || this.setupKind === 'champ';
    if (race) {
      const laps = this.lapsFor($('#s-laps').value, def);
      const ws = this.wearScaleFor(laps, def);
      const lifes = ['S', 'M', 'H'].map(c => `${COMPOUNDS[c].name}: ~${this.tyreLife(c, def, ws)} tur`).join(' · ');
      const ratio = laps / def.laps;
      const start = $('#s-compound').value;
      const lifeStart = this.tyreLife(start, def, ws);
      let plan = '';
      if (ratio >= 0.25 && !['I', 'W'].includes(start)) {
        const next = start === 'H' ? 'M' : 'H';
        const stopLap = Math.max(2, Math.min(laps - 1, Math.min(lifeStart, Math.round(laps * 0.45))));
        plan = `Öneri: ${COMPOUNDS[start].name} ile başla, <b>${stopLap}. turda</b> ${COMPOUNDS[next].name} lastiğe geç (pit penceresi ${Math.max(2, stopLap - 2)}–${Math.min(laps - 1, stopLap + 3)}). İki farklı kuru lastik kuralı geçerli.`;
        this.plannedStop = { lap: stopLap, compound: next };
      } else { plan = 'Kısa yarış: pit stop zorunlu değil.'; this.plannedStop = null; }
      $('#strategy').hidden = false;
      $('#strategy').innerHTML = `<b>Strateji</b> · ${laps} tur · Lastik aşınması ×${ws.toFixed(1)}<br>Tahmini lastik ömrü — ${lifes}<br>${plan}<br><label style="margin:6px 0 0"><input type="checkbox" id="s-plan" ${this.plannedStop ? 'checked' : ''}> Planlanan pit stopu otomatik iste</label>`;
    } else $('#strategy').hidden = true;
  }

  baseSessionSettings(def, extra = {}) {
    const S = this.settings;
    const wKey = $('#s-weather').value === 'random' ? Object.keys(WEATHER_PRESETS)[Math.floor(Math.random() * 6)] : $('#s-weather').value;
    return Object.assign({
      mode: S.mode, difficulty: S.difficulty, assists: { ...S.assists }, weather: wKey,
      damage: S.damage, safetyCar: S.safetyCar, playerDriverId: $('#s-driver').value, seed: (Math.random() * 1e9) | 0,
      startCompound: $('#s-compound').value,
    }, extra);
  }

  roundFor(id) { return this.data.calendar.rounds.find(r => r.circuit === id); }

  timeOfDay(round) {
    const v = $('#s-tod').value;
    if (v === 'auto') return round?.night ? 'night' : round?.twilight ? 'dusk' : 'day';
    return v;
  }

  async startFromSetup() {
    this.audio.init();
    const kind = this.setupKind;
    const id = $('#s-circuit').value;
    const def = await this.getCircuit(id);
    const round = this.roundFor(id);
    if (kind === 'quick') {
      const laps = this.lapsFor($('#s-laps').value, def);
      const gridMode = $('#s-grid').value;
      const st = this.baseSessionSettings(def, { session: 'race', laps, aiCount: Number($('#s-ai').value), wearScale: this.wearScaleFor(laps, def) });
      if (gridMode !== 'perf') st.gridOrder = this.makeGrid(gridMode, st.playerDriverId, st.aiCount);
      if ($('#s-plan')?.checked && this.plannedStop) { st.plannedStopLap = this.plannedStop.lap; st.plannedCompound = this.plannedStop.compound; }
      this.flow = { kind: 'quick', retry: () => this.startFromSetup() };
      return this.startSession({ def, round, title: `${round?.gp || def.name} — Yarış`, st });
    }
    if (kind === 'trial' || kind === 'practice') {
      const st = this.baseSessionSettings(def, { session: kind === 'trial' ? 'trial' : 'practice', laps: 999, practiceTraffic: $('#s-traffic').checked, aiCount: 21 });
      if (kind === 'trial') st.weather = 'clear';
      this.flow = { kind, retry: () => this.startFromSetup() };
      return this.startSession({ def, round, title: kind === 'trial' ? `Zaman Denemesi — ${def.name}` : `Serbest Antrenman — ${def.name}`, st });
    }
    if (kind === 'weekend') {
      const laps = this.lapsFor($('#s-laps').value, def);
      this.weekend = this.newWeekend(round, def, laps, null);
      return this.weekendHub();
    }
    if (kind === 'champ') {
      const champ = {
        season: 2026, playerDriverId: $('#s-driver').value, round: 0, lapsOpt: $('#s-laps').value, qtime: Number($('#s-qtime').value),
        drivers: Object.fromEntries(this.data.drivers.map(d => [d.id, 0])), teams: Object.fromEntries(this.data.teamList.map(t => [t.id, 0])),
        results: [], weekendStep: 0, wins: {}, podiums: {},
      };
      saveChampionship(champ);
      return this.openChampionship();
    }
  }

  makeGrid(mode, playerId, aiCount) {
    let ids = this.data.drivers.map(d => d.id);
    const perf = (id) => { const d = this.data.drivers.find(x => x.id === id); const p = this.data.teams[d.team].performance; return (p.power + p.aero) / 2 + (d.skills.quali - 0.88) * 0.25; };
    ids.sort((a, b) => perf(b) - perf(a));
    if (mode === 'random') ids.sort(() => Math.random() - 0.5);
    if (mode === 'back' || mode === 'pole') {
      ids = ids.filter(i => i !== playerId);
      ids = ids.slice(0, aiCount);
      if (mode === 'back') ids.push(playerId); else ids.unshift(playerId);
    }
    return ids;
  }

  async startSession({ def, round, title, st, extraCfg = {} }) {
    if (this.game) { this.game.stop(); this.game = null; }
    st.timeOfDay = this.timeOfDay(round);
    const r = Object.assign({}, round || {}, { night: st.timeOfDay === 'night', twilight: st.timeOfDay === 'dusk' });
    this.settings.timeOfDay = st.timeOfDay;
    this.settings.quality = this.settings.quality || 'auto';
    const settingsForWorld = Object.assign({}, this.settings, { quality: this.effectiveQuality() });
    this.loading('Pist yükleniyor…');
    try {
      const game = new Game(this, { circuitDef: def, round: r, title, sessionSettings: st, championship: this.flow?.champ || null, ...extraCfg });
      game.settings = settingsForWorld;
      this.game = game;
      await game.start();
    } catch (e) {
      console.error(e);
      this.loading(null);
      alert('Oturum başlatılamadı: ' + e.message);
      this.show('menu');
    }
  }

  // ---------- Oturum sonu ----------
  onSessionEnd(game, rows) {
    const s = game.session;
    const kind = s.settings.session;
    const player = game.player;
    game.stop();
    this.game = null;
    if (kind === 'trial') {
      const best = player.bestLap;
      const isRec = best ? saveRecord(game.track.id, best, player.id) : false;
      return this.showResults('Zaman Denemesi', `<p>En iyi tur: <b>${fmtTime(best)}</b>${isRec ? ' — <span class="ok">Yeni kişisel rekor!</span>' : ''}</p>${this.lapTable(player)}`, [['Tekrar', () => this.flow.retry()], ['Ana menü', () => this.go('menu')]]);
    }
    if (kind === 'practice') {
      return this.showResults('Antrenman bitti', this.lapTable(player), [['Devam', () => (this.flow.onEnd ? this.flow.onEnd(null, game) : this.go('menu'))]]);
    }
    if (kind === 'quali') return this.flow.onEnd(player.bestLap, game);
    // yarış / sprint
    if (this.flow?.onEnd) return this.flow.onEnd(rows, game);
    this.showResults(`${game.cfg.title} — Sonuç`, this.raceTable(rows, s), [['Tekrar', () => this.flow.retry()], ['Ana menü', () => this.go('menu')]]);
  }

  lapTable(e) {
    if (!e.laps.length) return '<p>Tamamlanmış tur yok.</p>';
    return `<table><tr><th>Tur</th><th>Süre</th><th>Lastik</th><th>Geçerli</th></tr>${e.laps.map((l, k) => `<tr><td>${k + 1}</td><td>${fmtTime(l.time)}</td><td>${COMPOUNDS[l.compound].name}</td><td>${l.valid ? '<span class="ok">✓</span>' : '<span class="bad">Pist sınırı</span>'}</td></tr>`).join('')}</table>`;
  }

  raceTable(rows, s) {
    const leader = rows[0];
    const fl = s?.fastestLap;
    return `<table><tr><th>Sıra</th><th>Pilot</th><th>Takım</th><th>Tur</th><th>Süre / Fark</th><th>En iyi tur</th><th>Pit</th><th>Ceza</th><th>Puan</th></tr>${rows.map(r => {
      const team = this.data.teams[r.team];
      let gap = r.retired ? 'DNF' : r.time == null ? (r.laps < leader.laps ? `+${leader.laps - r.laps} tur` : '—') : r.pos === 1 ? fmtTime(r.time) : (r.laps < leader.laps ? `+${leader.laps - r.laps} tur` : `+${(r.time - leader.time).toFixed(3)}`);
      return `<tr class="${r.isPlayer ? 'me' : ''}"><td>${r.pos}</td><td><span class="sw" style="background:${team.colors.primary}"></span>${esc(r.name)}</td><td>${esc(team.name)}</td><td>${r.laps}</td><td>${gap}</td><td>${fmtTime(r.best)}${fl && fl.id === r.id ? ' 🟣' : ''}</td><td>${r.pits}</td><td>${r.penalties ? r.penalties + ' sn' : ''}</td><td>${r.points || ''}</td></tr>`;
    }).join('')}</table>`;
  }

  showResults(title, html, actions) {
    $('#res-title').textContent = title;
    $('#res-body').innerHTML = html;
    const a = $('#res-actions'); a.innerHTML = '';
    actions.forEach(([label, fn], k) => { const b = document.createElement('button'); b.textContent = label; if (k === 0) b.className = 'primary'; b.onclick = fn; a.appendChild(b); });
    this.show('results');
  }

  // ---------- Hafta sonu ----------
  newWeekend(round, def, laps, champ) {
    const steps = round?.sprint ? ['practice', 'sprintQuali', 'sprint', 'quali', 'race'] : ['practice', 'quali', 'race'];
    return { round, def, laps, sprintLaps: Math.max(2, Math.round(laps / 3)), steps, step: 0, champ, grid: null, sprintGrid: null, qtime: champ?.qtime || Number($('#s-qtime').value), playerId: champ?.playerDriverId || $('#s-driver').value, log: [] };
  }

  stepName(k) { return { practice: 'Serbest antrenman', sprintQuali: 'Sprint sıralaması', sprint: 'Sprint yarışı', quali: 'Sıralama (Q1-Q2-Q3)', race: 'Yarış' }[k]; }

  weekendHub() {
    const w = this.weekend;
    const cur = w.steps[w.step];
    const body = `<div class="info"><b>${esc(w.round?.gp || w.def.name)}</b> · ${esc(w.def.name)} · Yarış ${w.laps} tur${w.round?.sprint ? ` · Sprint ${w.sprintLaps} tur` : ''}</div>
      <ol>${w.steps.map((s, k) => `<li class="${k < w.step ? 'ok' : ''}">${k === w.step ? '<b>▶ ' : ''}${this.stepName(s)}${k === w.step ? '</b>' : ''}${w.log[k] ? ` — ${w.log[k]}` : ''}</li>`).join('')}</ol>
      ${w.grid ? `<p>Yarış grid'i: ${w.grid.slice(0, 10).map((id, k) => `${k + 1}. ${this.data.drivers.find(d => d.id === id).short}`).join(' · ')}…</p>` : ''}`;
    if (!cur) return;
    const acts = [[`${this.stepName(cur)}: Sür`, () => this.playStep()], [`Simüle et`, () => this.simulateStep()]];
    if (cur === 'practice') acts.push(['Antrenmanı atla', () => { w.log[w.step] = 'atlandı'; w.step++; this.weekendHub(); }]);
    acts.push(['Ana menü', () => this.go('menu')]);
    this.showResults(w.champ ? `Şampiyona 2026 — ${w.round.round}. yarış` : 'Yarış hafta sonu', body, acts);
  }

  async playStep() {
    const w = this.weekend, cur = w.steps[w.step];
    const def = w.def, round = w.round;
    const base = { mode: this.settings.mode, difficulty: this.settings.difficulty, assists: { ...this.settings.assists }, damage: this.settings.damage, safetyCar: this.settings.safetyCar, playerDriverId: w.playerId, seed: (Math.random() * 1e9) | 0 };
    if (!w.weather) w.weather = $('#s-weather').value === 'random' || w.champ ? this.randomWeather() : $('#s-weather').value;
    base.weather = w.weather;
    if (cur === 'practice') {
      this.flow = { kind: 'practice', champ: w.champ, onEnd: () => { w.log[w.step] = 'tamamlandı'; w.step++; this.weekendHub(); } };
      return this.startSession({ def, round, title: `Serbest antrenman — ${def.name}`, st: { ...base, session: 'practice', laps: 999, practiceTraffic: true } });
    }
    if (cur === 'quali' || cur === 'sprintQuali') return this.playQualifying(cur === 'sprintQuali' ? 'sprintGrid' : 'grid', base);
    if (cur === 'race' || cur === 'sprint') {
      const isSprint = cur === 'sprint';
      const laps = isSprint ? w.sprintLaps : w.laps;
      const grid = isSprint ? w.sprintGrid : w.grid;
      const st = { ...base, session: isSprint ? 'sprint' : 'race', laps, gridOrder: grid, wearScale: this.wearScaleFor(laps, def), startCompound: this.weekendStartCompound(base.weather) };
      const stopLap = laps >= 8 && !isSprint ? Math.round(laps * 0.45) : 0;
      if (stopLap) { st.plannedStopLap = stopLap; st.plannedCompound = 'H'; }
      this.flow = { kind: cur, champ: w.champ, onEnd: (rows, game) => this.afterRace(rows, game, isSprint) };
      return this.startSession({ def, round, title: `${round?.gp || def.name} — ${isSprint ? 'Sprint' : 'Yarış'}`, st });
    }
  }

  weekendStartCompound(weather) { const p = WEATHER_PRESETS[weather]; return p.rain[0] > 0.6 ? 'W' : p.rain[0] > 0.25 ? 'I' : 'M'; }
  randomWeather() { const r = Math.random(); return r < 0.55 ? 'clear' : r < 0.75 ? 'cloudy' : r < 0.85 ? 'changing' : r < 0.93 ? 'light' : r < 0.97 ? 'drying' : 'heavy'; }

  // Q1/Q2/Q3: oyuncu her bölümde süre sınırı içinde en iyi turunu atar, rakip süreleri simüle edilir
  playQualifying(target, base) {
    const w = this.weekend;
    const all = this.data.drivers.map(d => d.id);
    const segs = [{ name: 'Q1', cut: 16 }, { name: 'Q2', cut: 10 }, { name: 'Q3', cut: 10 }];
    const lens = w.qtime >= 1000 ? [1080, 900, 720] : w.qtime >= 360 ? [360, 300, 240] : [180, 180, 180];
    const sprintQ = target === 'sprintGrid';
    const state = { seg: 0, alive: all.slice(), times: {}, final: [] };
    const aiTimesFor = (game, segIdx) => {
      const out = {};
      const rng = mulberry32((Math.random() * 1e9) | 0);
      for (const id of state.alive) {
        if (id === w.playerId) continue;
        const d = this.data.drivers.find(x => x.id === id);
        const t = game.session.simulatedLapTime({ team: this.data.teams[d.team], driver: d }) * 1.045 * (1 - segIdx * 0.002);
        out[id] = { time: t, revealAt: 0.15 + rng() * 0.8 };
      }
      return out;
    };
    const runSeg = () => {
      const seg = segs[state.seg];
      const st = { ...base, session: 'quali', laps: 999, timeLimit: lens[state.seg], startCompound: (WEATHER_PRESETS[base.weather].rain[0] > 0.25 ? 'I' : 'S') };
      let aiTimes = null;
      const qualiBoard = function (playerBest) {
        // bu fonksiyon HUD tarafından çağrılır (this = Game değil)
        const game = app.game;
        if (!game) return [];
        if (!aiTimes) aiTimes = aiTimesFor(game, state.seg);
        const frac = 1 - Math.max(0, game.qualiTimer) / lens[state.seg];
        const rows = state.alive.map(id => {
          const d = app.data.drivers.find(x => x.id === id);
          const isPlayer = id === w.playerId;
          const time = isPlayer ? playerBest : (frac >= aiTimes[id].revealAt ? aiTimes[id].time : null);
          return { id, short: d.short, color: app.data.teams[d.team].colors.primary, time, isPlayer };
        });
        rows.sort((a, b) => (a.time ?? 1e9) - (b.time ?? 1e9));
        rows.forEach((r, k) => { r.out = state.seg < 2 && k >= seg.cut; });
        return rows;
      };
      this.flow = {
        kind: 'quali', champ: w.champ,
        onEnd: (best, game) => {
          if (!aiTimes) aiTimes = aiTimesFor(game, state.seg);
          const rows = state.alive.map(id => ({ id, time: id === w.playerId ? (best ?? Infinity) : aiTimes[id].time }));
          rows.sort((a, b) => a.time - b.time);
          for (const r of rows) state.times[r.id] = { ...(state.times[r.id] || {}), [seg.name]: r.time };
          const eliminated = state.seg < 2 ? rows.slice(seg.cut) : [];
          if (state.seg === 2) state.final = rows.map(r => r.id).concat(state.final);
          else { state.final = eliminated.map(r => r.id).concat(state.final); state.alive = rows.slice(0, seg.cut).map(r => r.id); }
          const playerOut = state.seg === 2 || eliminated.some(r => r.id === w.playerId);
          const tbl = this.qualiTable(rows, seg.name, state.seg < 2 ? seg.cut : 99);
          if (!playerOut) {
            state.seg++;
            this.showResults(`${sprintQ ? 'Sprint sıralaması' : 'Sıralama'} — ${seg.name} sonucu`, tbl + `<p class="ok">${segs[state.seg].name} için kaldın!</p>`, [[`${segs[state.seg].name}${{ Q2: "'ye", Q3: "'e" }[segs[state.seg].name]} çık`, () => runSeg()]]);
          } else {
            // kalan bölümleri simüle et
            while (state.seg < 2) {
              state.seg++;
              const sg = segs[state.seg];
              const rng = mulberry32((Math.random() * 1e9) | 0);
              const rs = state.alive.map(id => ({ id, time: id === w.playerId ? Infinity : this.simQualiTime(id, rng, state.seg) }));
              rs.sort((a, b) => a.time - b.time);
              if (state.seg === 2) state.final = rs.map(r => r.id).concat(state.final);
              else { state.final = rs.slice(sg.cut).map(r => r.id).concat(state.final); state.alive = rs.slice(0, sg.cut).map(r => r.id); }
            }
            this.finishQualifying(target, state.final, tbl, sprintQ);
          }
        },
      };
      this.startSession({ def: w.def, round: w.round, title: `${sprintQ ? 'Sprint sıralaması' : 'Sıralama'} ${seg.name}`, st, extraCfg: { qualiBoard } });
    };
    runSeg();
  }

  simQualiTime(id, rng, seg = 0) {
    const d = this.data.drivers.find(x => x.id === id), p = this.data.teams[d.team].performance;
    const pace = (p.power + p.aero) / 2 + (d.skills.quali - 0.9) * 0.3;
    const base = this.weekend.def.lengthOfficial / 62;
    return base * (1.08 - pace * 0.1) * (1 + (rng() - 0.5) * 0.008) * (1 - seg * 0.002);
  }

  qualiTable(rows, name, cut) {
    return `<table><tr><th>Sıra</th><th>Pilot</th><th>${name}</th></tr>${rows.map((r, k) => { const d = this.data.drivers.find(x => x.id === r.id); const t = this.data.teams[d.team]; return `<tr class="${r.id === this.weekend.playerId ? 'me' : ''}" style="${k >= cut ? 'opacity:.5' : ''}"><td>${k + 1}</td><td><span class="sw" style="background:${t.colors.primary}"></span>${esc(d.name)}</td><td>${Number.isFinite(r.time) ? fmtTime(r.time) : 'Zaman yok'}</td></tr>`; }).join('')}</table>`;
  }

  finishQualifying(target, order, tbl, sprintQ) {
    const w = this.weekend;
    w[target] = order;
    const pos = order.indexOf(w.playerId) + 1;
    w.log[w.step] = `${pos}. sıra`;
    w.step++;
    if (w.champ) this.saveWeekendToChamp();
    this.showResults(`${sprintQ ? 'Sprint sıralaması' : 'Sıralama'} tamamlandı`, `<p>Grid pozisyonun: <b>${pos}</b></p><h3>Son grid</h3><ol>${order.map(id => { const d = this.data.drivers.find(x => x.id === id); return `<li class="${id === w.playerId ? 'me' : ''}">${flag(d.nat)} ${esc(d.name)} — ${esc(this.data.teams[d.team].name)}</li>`; }).join('')}</ol>`, [['Devam', () => this.weekendHub()]]);
  }

  simulateStep() {
    const w = this.weekend, cur = w.steps[w.step];
    const rng = mulberry32((Math.random() * 1e9) | 0);
    if (cur === 'practice') { w.log[w.step] = 'simüle edildi'; w.step++; return this.weekendHub(); }
    if (cur === 'quali' || cur === 'sprintQuali') {
      const order = this.data.drivers.map(d => ({ id: d.id, t: this.simQualiTime(d.id, rng) })).sort((a, b) => a.t - b.t).map(r => r.id);
      return this.finishQualifying(cur === 'sprintQuali' ? 'sprintGrid' : 'grid', order, '', cur === 'sprintQuali');
    }
    // yarış simülasyonu: tempo + grid + şans + emeklilik
    const isSprint = cur === 'sprint';
    const grid = (isSprint ? w.sprintGrid : w.grid) || this.data.drivers.map(d => d.id);
    const laps = isSprint ? w.sprintLaps : w.laps;
    const lapBase = w.def.lengthOfficial / 58;
    const rows = grid.map((id, k) => {
      const d = this.data.drivers.find(x => x.id === id), t = this.data.teams[d.team], p = t.performance;
      const pace = (p.power + p.aero) / 2 + (d.skills.race - 0.9) * 0.3;
      const retired = rng() < (1 - p.reliability) * 0.5 * Math.min(1, laps / 30) + (1 - d.skills.consistency) * 0.05;
      const time = laps * lapBase * (1.08 - pace * 0.1) * (1 + (rng() - 0.5) * 0.01) + k * 0.6 + (laps >= 8 && !isSprint ? 22 : 0);
      return { id, name: d.name, short: d.short, team: d.team, laps: retired ? Math.floor(laps * rng()) : laps, time: retired ? null : time, retired, best: lapBase * (1.08 - pace * 0.1) * (0.99 + rng() * 0.01), pits: laps >= 8 && !isSprint ? 1 : 0, penalties: 0, isPlayer: id === w.playerId };
    });
    rows.sort((a, b) => (a.retired - b.retired) || (b.laps - a.laps) || ((a.time ?? 1e9) - (b.time ?? 1e9)));
    const pts = isSprint ? [8, 7, 6, 5, 4, 3, 2, 1] : [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
    rows.forEach((r, k) => { r.pos = k + 1; r.points = r.retired ? 0 : (pts[k] || 0); });
    this.afterRace(rows, null, isSprint);
  }

  afterRace(rows, game, isSprint) {
    const w = this.weekend;
    const pos = rows.find(r => r.isPlayer)?.pos;
    w.log[w.step] = pos ? `${pos}. bitirdin` : 'tamamlandı';
    w.step++;
    const html = this.raceTable(rows, game?.session);
    if (w.champ) {
      const c = loadChampionship();
      for (const r of rows) {
        c.drivers[r.id] = (c.drivers[r.id] || 0) + (r.points || 0);
        c.teams[r.team] = (c.teams[r.team] || 0) + (r.points || 0);
        if (!isSprint && r.pos === 1) c.wins[r.id] = (c.wins[r.id] || 0) + 1;
        if (!isSprint && r.pos <= 3) c.podiums[r.id] = (c.podiums[r.id] || 0) + 1;
      }
      if (!isSprint) { c.results.push({ round: w.round.round, gp: w.round.gp, top3: rows.slice(0, 3).map(r => r.id), playerPos: pos }); c.round++; c.weekendStep = 0; c.weekend = null; }
      else c.weekend = this.serialWeekend();
      saveChampionship(c);
      const next = !isSprint ? [['Şampiyona tablosu', () => this.openChampionship()]] : [['Devam', () => this.weekendHub()]];
      return this.showResults(`${w.round.gp} — ${isSprint ? 'Sprint' : 'Yarış'} sonucu`, html, next);
    }
    const next = w.step < w.steps.length ? [['Devam', () => this.weekendHub()]] : [['Ana menü', () => this.go('menu')]];
    this.showResults(`${w.round?.gp || w.def.name} — ${isSprint ? 'Sprint' : 'Yarış'} sonucu`, html, next);
  }

  serialWeekend() { const w = this.weekend; return { step: w.step, grid: w.grid, sprintGrid: w.sprintGrid, log: w.log, weather: w.weather }; }
  saveWeekendToChamp() { const c = loadChampionship(); if (!c) return; c.weekend = this.serialWeekend(); saveChampionship(c); }

  // ---------- Şampiyona ----------
  async openChampionship() {
    const c = loadChampionship();
    if (!c) { this.openSetup('champ'); return; }
    const rounds = this.data.calendar.rounds;
    const standings = Object.entries(c.drivers).sort((a, b) => b[1] - a[1]);
    const teamSt = Object.entries(c.teams).sort((a, b) => b[1] - a[1]);
    const d = (id) => this.data.drivers.find(x => x.id === id);
    const done = c.round >= rounds.length;
    const next = rounds[c.round];
    let body = `<div class="info">Oyuncu: <b>${esc(d(c.playerDriverId).name)}</b> (${esc(this.data.teams[d(c.playerDriverId).team].name)}) · Yarış: ${c.round}/${rounds.length}${next ? ` · Sıradaki: <b>${esc(next.gp)}</b>${next.sprint ? ' (sprint)' : ''}` : ' · <b>Sezon tamamlandı!</b>'}</div>`;
    body += `<div class="grid2"><div><h3>Pilotlar şampiyonası</h3><table><tr><th>#</th><th>Pilot</th><th>Puan</th><th>Galibiyet</th></tr>${standings.map(([id, p], k) => { const x = d(id); return `<tr class="${id === c.playerDriverId ? 'me' : ''}"><td>${k + 1}</td><td><span class="sw" style="background:${this.data.teams[x.team].colors.primary}"></span>${flag(x.nat)} ${esc(x.name)}</td><td>${p}</td><td>${c.wins[id] || ''}</td></tr>`; }).join('')}</table></div>`;
    body += `<div><h3>Takımlar şampiyonası</h3><table><tr><th>#</th><th>Takım</th><th>Puan</th></tr>${teamSt.map(([id, p], k) => `<tr><td>${k + 1}</td><td><span class="sw" style="background:${this.data.teams[id].colors.primary}"></span>${esc(this.data.teams[id].name)}</td><td>${p}</td></tr>`).join('')}</table>`;
    body += `<h3>Takvim</h3><table>${rounds.map((r, k) => { const res = c.results.find(x => x.round === r.round); return `<tr><td>${r.round}</td><td>${flag(r.country)} ${esc(r.gp)}${r.sprint ? ' <small>S</small>' : ''}</td><td>${res ? res.top3.map(id => d(id).short).join(' · ') + (res.playerPos ? ` (sen: ${res.playerPos}.)` : '') : k === c.round ? '<b>sıradaki</b>' : ''}</td></tr>`; }).join('')}</table></div></div>`;
    const acts = [];
    if (!done) acts.push([`${next.gp} hafta sonuna git`, async () => {
      const def = await this.getCircuit(next.circuit);
      const laps = this.lapsFor(c.lapsOpt, def);
      this.weekend = this.newWeekend(next, def, laps, c);
      if (c.weekend) Object.assign(this.weekend, c.weekend);
      this.weekendHub();
    }]);
    acts.push(['Ana menü', () => this.go('menu')]);
    acts.push(['Sezonu sıfırla', () => { if (confirm('Şampiyona kaydı silinsin mi?')) { clearChampionship(); this.openSetup('champ'); } }]);
    this.showResults('Şampiyona 2026', body, acts);
  }

  // ---------- Bilgi sayfaları ----------
  page(title, html) { $('#page-title').textContent = title; $('#page-body').innerHTML = html; this.show('page'); }

  openGarage() {
    const bars = (label, v) => `<p>${label}</p><div class="bar"><i style="width:${Math.round((v - 0.8) / 0.2 * 100)}%"></i></div>`;
    const html = `<p class="info">Takım performans değerleri oyun dengesi içindir ve <code>data/teams.json</code> dosyasından düzenlenebilir. Araç modelleri şu an geçici yer tutucudur; Tripo üretimi onaylandığında takıma özel modeller yüklenecek. Resmî logolar ve sponsor görselleri dahil değildir (yetkili dosyalar için yuva hazır).</p>
    <div class="cards">${this.data.teamList.map(t => `<div class="card" style="--c:${t.colors.primary}"><h4>${esc(t.name)}</h4><p>${esc(t.officialName)}</p><p>Motor: ${esc(t.engine)}</p>${bars('Güç', t.performance.power)}${bars('Aero', t.performance.aero)}${bars('Güvenilirlik', t.performance.reliability)}${bars('Pit ekibi', t.performance.pitCrew)}
    ${this.data.drivers.filter(d => d.team === t.id).map(d => `<p><b>#${d.number} ${esc(d.name)}</b> ${flag(d.nat)} ${NAT[d.nat] || d.nat}</p>`).join('')}</div>`).join('')}</div>`;
    this.page('Garaj · 2026 takımları ve pilotları', html);
  }

  openControls() {
    const html = `<div class="grid2"><div><h3>Klavye</h3><table>${KEY_HELP.map(([k, v]) => `<tr><td><b>${k}</b></td><td>${v}</td></tr>`).join('')}<tr><td><b>V</b></td><td>Önceki kamera</td></tr><tr><td><b>] / [</b></td><td>Diğer araçları izle / geri dön</td></tr></table></div>
    <div><h3>Oyun kumandası</h3><table><tr><td>Sol çubuk</td><td>Direksiyon</td></tr><tr><td>RT / LT</td><td>Gaz / Fren</td></tr><tr><td>RB / LB</td><td>Vites + / −</td></tr><tr><td>A</td><td>Boost</td></tr><tr><td>B</td><td>Düz Mod</td></tr><tr><td>X</td><td>Overtake Mode</td></tr><tr><td>Y</td><td>Kamera</td></tr><tr><td>Yön ↑ / ↓</td><td>Pit / Telsiz</td></tr><tr><td>Start</td><td>Duraklat</td></tr></table>
    <h3>Dokunmatik (tablet / telefon)</h3><p>Sol altta direksiyon şeridi (parmağını sürükle) veya Ayarlar'dan eğerek sürüş. Sağ altta GAZ ve FREN. Üstteki düğmeler: Boost, Overtake, Aero, Kamera, Pit, Telsiz, Limit, Duraklat. En iyi deneyim için cihazı yatay tutun.</p>
    <h3>2026 kuralları kısaca</h3><p><b>Aktif aero:</b> belirlenen düzlüklerde Düz Mod (düşük sürtünme), virajlarda Viraj Modu. Frenle otomatik kapanır.<br><b>Overtake Mode:</b> algılama noktasında öndekine 1 sn'den yakınsan bir sonraki tur ek elektrik enerjisi ve yüksek hızda tam güç.<br><b>Boost:</b> bataryadan anlık tam MGU-K gücü.<br><b>Enerji:</b> frenleme ve düzlük sonlarında şarj; batarya bitince güç düşer.</p></div></div>`;
    this.page('Kontroller', html);
  }

  async openValidation() {
    const rep = await loadValidationReport();
    if (!rep) return this.page('Pist doğrulama', '<p>Rapor bulunamadı.</p>');
    const rows = rep.report.map(r => {
      const best = r.lapTimes.length > 1 ? Math.min(...r.lapTimes.slice(1)) : null;
      const codes = {}; r.issues.forEach(i => codes[i.code] = (codes[i.code] || 0) + 1);
      return `<tr><td>${esc(r.name)}</td><td>${r.length} m</td><td>${r.lapTimes.length}/10</td><td>${fmtTime(best)}</td><td class="${r.passed ? 'ok' : 'bad'}">${r.passed ? 'GEÇTİ' : 'KALDI'}</td><td>${r.errors}</td><td>${r.warnings}</td><td><small>${Object.entries(codes).map(([k, v]) => `${k}×${v}`).join(' ') || '—'}</small></td><td><button data-val="${r.id}">Tarayıcıda yeniden test et</button></td></tr>`;
    }).join('');
    this.page('Pist doğrulama raporu', `<p class="info">Her pist için otomatik denetim: yol segmentleri, dejenere üçgenler, bağlantılar, çarpışma sürekliliği, köprüler, bariyerler, pit giriş/çıkışı ve <b>10 otomatik test turu</b> (yarış çizgisi, merkez, sol ve sağ kenar, pit turu). Oluşturma: ${new Date(rep.generated).toLocaleString('tr-TR')}. Yükseklik ve eğim (banking) verileri yaklaşık anahtar noktalardan üretilmiştir.</p>
      <table><tr><th>Pist</th><th>Uzunluk</th><th>Tur</th><th>En iyi test turu</th><th>Durum</th><th>Hata</th><th>Uyarı</th><th>Kodlar</th><th></th></tr>${rows}</table><pre id="val-out" class="info" hidden></pre>`);
    $$('[data-val]').forEach(b => b.onclick = async () => {
      const id = b.dataset.val; const out = $('#val-out'); out.hidden = false; out.textContent = `${id}: doğrulanıyor (10 tur simülasyonu, birkaç saniye sürebilir)…`;
      await new Promise(r => setTimeout(r, 30));
      const { validateTrack } = await import('./validate.js');
      const t0 = performance.now();
      const track = new Track(await this.getCircuit(id));
      const r = validateTrack(track);
      out.textContent = `${r.name}: ${r.passed ? 'GEÇTİ' : 'KALDI'} · ${r.lapTimes.length} tur · hata ${r.errors} · uyarı ${r.warnings} · ${Math.round(performance.now() - t0)} ms\n` + r.issues.slice(0, 30).map(i => `[${i.sev}] ${i.code} ${i.msg}`).join('\n');
    });
  }

  openAssets() {
    const m = this.data.manifest;
    const groups = {};
    for (const a of m.assets) (groups[a.category] ||= []).push(a);
    const st = (s) => s === 'ready' ? '<span class="ok">hazır</span>' : s === 'generating' ? '<span class="warn">üretiliyor</span>' : '<span class="bad">eksik</span>';
    const html = `<p class="info">Tüm ayrıntılı 3B varlıklar Tripo Studio MCP ile üretilecek. Kredi bütçesi onaylanana kadar hiçbir üretim başlatılmadı; şu an oyunda geçici yer tutucu modeller kullanılıyor. Bir varlık <b>hazır</b> olduğunda (<code>assets/manifest.json</code>) oyun onu otomatik yükler. Resmî logolar ve sponsorlar yalnızca yetkili dosyalarla eklenebilir.</p>
      ${Object.entries(groups).map(([g, list]) => `<h3>${esc(g)}</h3><table><tr><th>Varlık</th><th>Öncelik</th><th>Durum</th><th>Dosya</th><th>Tripo görev no</th></tr>${list.map(a => `<tr><td>${esc(a.name)}</td><td>${a.priority}</td><td>${st(a.status)}</td><td><code>${esc(a.file)}</code></td><td>${a.tripoTaskId ? esc(a.tripoTaskId) : '—'}</td></tr>`).join('')}</table>`).join('')}`;
    this.page('3B varlık durumu (Tripo)', html);
  }

  // ---------- Ayarlar ----------
  openSettings() { this.syncSettingsUI(); this.show('settings'); }

  syncSettingsUI() {
    const S = this.settings;
    const set = (id, v) => { const el = $('#' + id); if (el.type === 'checkbox') el.checked = !!v; else el.value = v; const o = $('#' + id + '-v'); if (o) o.textContent = typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v; };
    set('o-mode', S.mode); set('o-diff', S.difficulty); set('o-abs', S.assists.abs); set('o-tc', S.assists.tc); set('o-steer', S.assists.steer); set('o-gear', S.assists.autoGear); set('o-line', S.assists.racingLine); set('o-aero', S.assists.autoAero);
    set('o-damage', S.damage); set('o-sc', S.safetyCar); set('o-sens', S.sensitivity); set('o-tilt', S.tilt); set('o-touch', S.forceTouch);
    set('o-quality', S.quality); set('o-fov', S.fov); set('o-camh', S.camHeight); set('o-camd', S.camDist); set('o-shake', S.camShake); set('o-head', S.headMove); set('o-mirrors', S.mirrors);
    set('o-vol', S.volumes.master); set('o-veng', S.volumes.engine); set('o-vfx', S.volumes.effects); set('o-vrad', S.volumes.radio); set('o-voice', S.voice); set('o-subs', S.subtitles);
  }

  bindSettings() {
    const S = this.settings;
    const map = {
      'o-mode': v => S.mode = v, 'o-diff': v => S.difficulty = Number(v), 'o-abs': v => S.assists.abs = v, 'o-tc': v => S.assists.tc = v, 'o-steer': v => S.assists.steer = v, 'o-gear': v => S.assists.autoGear = v,
      'o-line': v => S.assists.racingLine = v, 'o-aero': v => S.assists.autoAero = v, 'o-damage': v => S.damage = v, 'o-sc': v => S.safetyCar = v,
      'o-sens': v => { S.sensitivity = Number(v); this.input.sensitivity = S.sensitivity; },
      'o-tilt': async v => { S.tilt = v; if (v) { const ok = await this.input.enableTilt(); if (!ok) { S.tilt = false; alert('Hareket sensörüne erişilemedi.'); this.syncSettingsUI(); } } else this.input.tilt.enabled = false; },
      'o-touch': v => S.forceTouch = v,
      'o-quality': v => { S.quality = v; }, 'o-fov': v => S.fov = Number(v), 'o-camh': v => S.camHeight = Number(v), 'o-camd': v => S.camDist = Number(v), 'o-shake': v => S.camShake = Number(v), 'o-head': v => S.headMove = Number(v), 'o-mirrors': v => S.mirrors = v,
      'o-vol': v => { S.volumes.master = Number(v); this.audio.applyVolumes(); }, 'o-veng': v => S.volumes.engine = Number(v), 'o-vfx': v => S.volumes.effects = Number(v), 'o-vrad': v => S.volumes.radio = Number(v),
      'o-voice': v => S.voice = v, 'o-subs': v => S.subtitles = v,
    };
    for (const [id, fn] of Object.entries(map)) {
      const el = $('#' + id);
      const ev = el.type === 'range' ? 'input' : 'change';
      el.addEventListener(ev, () => {
        const v = el.type === 'checkbox' ? el.checked : el.value;
        fn(v);
        const o = $('#' + id + '-v'); if (o) o.textContent = el.value;
        saveSettings(S);
        this.applyLiveSettings();
      });
    }
  }

  applyLiveSettings() {
    const g = this.game;
    if (!g) return;
    const S = this.settings;
    Object.assign(g.settings, { fov: S.fov, camShake: S.camShake, camHeight: S.camHeight, camDist: S.camDist, headMove: S.headMove, voice: S.voice, subtitles: S.subtitles, assists: S.assists, mirrors: S.mirrors });
    g.world.settings = g.settings;
    const car = g.player.car;
    Object.assign(car.assists, { abs: S.assists.abs, tc: S.assists.tc, steer: S.assists.steer, autoGear: S.assists.autoGear });
    g.world.setRacingLine(g.playerProfile, S.assists.racingLine && g.session.settings.mode !== 'pro');
    $('#touch').hidden = !(this.isTouch || S.forceTouch);
  }

  bindHudButtons() {
    $('#p-resume').onclick = () => this.game?.togglePause(false);
    $('#p-restart').onclick = () => { const f = this.flow; if (!this.game) return; const cfg = this.game.cfg; this.game.stop(); this.game = null; if (f?.kind === 'quali' || f?.kind === 'race' || f?.kind === 'sprint' || f?.kind === 'practice') this.startSession({ def: cfg.circuitDef, round: cfg.round, title: cfg.title, st: { ...cfg.sessionSettings, seed: (Math.random() * 1e9) | 0 }, extraCfg: cfg.qualiBoard ? { qualiBoard: cfg.qualiBoard } : {} }); else f?.retry?.(); };
    $('#p-end').onclick = () => { const g = this.game; if (!g) return; g.togglePause(false); if (g.session.isRace) { if (!confirm('Yarışı bitirmek istiyor musun? Kalan turlar simüle edilmez, mevcut sıralama kullanılır.')) { g.togglePause(true); return; } } g.endSession(); g.showResults(); };
    $('#p-settings').onclick = () => { this.inGameSettings = true; this.syncSettingsUI(); this.show('settings'); $('#hud').hidden = true; };
    $('#p-quit').onclick = () => { if (!confirm('Ana menüye dönülsün mü? Bu oturum kaydedilmez.')) return; this.game?.stop(); this.game = null; this.go('menu'); };
    $('#pit-ok').onclick = () => this.game?.confirmPit('ok');
    $('#pit-dt').onclick = () => this.game?.confirmPit('dt');
    $('#pit-cancel').onclick = () => this.game?.confirmPit('cancel');
    $('#pit-close').onclick = () => { $('#pitmenu').hidden = true; };
    $('#radio-close').onclick = () => { $('#radiomenu').hidden = true; };
    document.addEventListener('visibilitychange', () => { if (document.hidden && this.game && !this.game.paused) this.game.togglePause(true); });
  }
}

const app = new App();
window.app = app; // hata ayıklama ve otomatik testler için
app.init();
