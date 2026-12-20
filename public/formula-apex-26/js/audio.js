// Ses: WebAudio ile sentezlenen V6 turbo hibrit motor, lastik, rüzgâr, efektler
export class Audio {
  constructor() {
    this.ctx = null;
    this.volumes = { master: 0.8, engine: 0.8, effects: 0.7, radio: 0.9 };
  }

  init() {
    if (this.ctx) { if (this.ctx.state === 'suspended') this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain(); this.master.connect(ctx.destination);
    this.comp = ctx.createDynamicsCompressor(); this.comp.connect(this.master);
    // motor: 3 harmonik testere + kare, alçak geçiren filtre
    this.engineBus = ctx.createGain(); this.engineBus.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter(); this.engineFilter.type = 'lowpass'; this.engineFilter.Q.value = 2.5;
    this.engineBus.connect(this.engineFilter); this.engineFilter.connect(this.comp);
    this.osc = [];
    const defs = [[1, 'sawtooth', 0.45], [2, 'sawtooth', 0.22], [0.5, 'square', 0.18], [3, 'triangle', 0.12]];
    for (const [mul, type, g] of defs) {
      const o = ctx.createOscillator(); o.type = type;
      const gn = ctx.createGain(); gn.gain.value = g;
      o.connect(gn); gn.connect(this.engineBus); o.start();
      this.osc.push({ o, mul });
    }
    // turbo/MGU-K ıslığı
    this.whine = ctx.createOscillator(); this.whine.type = 'sine';
    this.whineGain = ctx.createGain(); this.whineGain.gain.value = 0;
    this.whine.connect(this.whineGain); this.whineGain.connect(this.comp); this.whine.start();
    // gürültü kaynakları (rüzgâr, lastik, yağmur)
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const mkNoise = (type, f, q) => {
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(fl); fl.connect(g); g.connect(this.comp); src.start();
      return { g, fl };
    };
    this.wind = mkNoise('lowpass', 700, 0.5);
    this.squeal = mkNoise('bandpass', 1800, 8);
    this.rumble = mkNoise('lowpass', 120, 1);
    this.rain = mkNoise('highpass', 3000, 0.3);
    // rakip motorları (tek ses, en yakın araç)
    this.other = ctx.createOscillator(); this.other.type = 'sawtooth';
    this.otherFilter = ctx.createBiquadFilter(); this.otherFilter.type = 'lowpass'; this.otherFilter.frequency.value = 1200;
    this.otherGain = ctx.createGain(); this.otherGain.gain.value = 0;
    this.other.connect(this.otherFilter); this.otherFilter.connect(this.otherGain); this.otherGain.connect(this.comp); this.other.start();
    this.applyVolumes();
  }

  applyVolumes() { if (this.master) this.master.gain.value = this.volumes.master; }

  update(car, others, cam, paused, wetRain) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const V = this.volumes;
    if (paused) { this.engineBus.gain.setTargetAtTime(0, t, 0.05); this.wind.g.gain.setTargetAtTime(0, t, 0.05); this.squeal.g.gain.setTargetAtTime(0, t, 0.05); this.otherGain.gain.setTargetAtTime(0, t, 0.05); this.rain.g.gain.setTargetAtTime(0, t, 0.1); this.whineGain.gain.setTargetAtTime(0, t, 0.05); this.rumble.g.gain.setTargetAtTime(0, t, 0.05); return; }
    // V6: 3 ateşleme / devir
    const f = car.rpm / 60 * 3;
    for (const { o, mul } of this.osc) o.frequency.setTargetAtTime(f * mul, t, 0.02);
    const load = 0.35 + car.throttle * 0.65;
    this.engineBus.gain.setTargetAtTime(0.16 * load * V.engine, t, 0.03);
    this.engineFilter.frequency.setTargetAtTime(600 + car.throttle * 2600 + car.rpm * 0.12, t, 0.04);
    this.whine.frequency.setTargetAtTime(2200 + car.rpm * 0.35, t, 0.05);
    this.whineGain.gain.setTargetAtTime(0.012 * (Math.abs(car.kPower) / 350e3) * V.engine, t, 0.05);
    const sp = Math.abs(car.u);
    this.wind.g.gain.setTargetAtTime(Math.min(0.12, sp * sp * 0.000012) * V.effects, t, 0.1);
    this.wind.fl.frequency.setTargetAtTime(300 + sp * 12, t, 0.1);
    const slip = Math.max(...car.slip);
    this.squeal.g.gain.setTargetAtTime(slip > 0.5 && sp > 5 && car.wet < 0.3 ? (slip - 0.5) * 0.18 * V.effects : 0, t, 0.05);
    const off = car.surf.some(x => x === 'kerb' || x === 'gravel' || x === 'grass');
    this.rumble.g.gain.setTargetAtTime(off && sp > 5 ? 0.25 * V.effects : 0, t, 0.04);
    this.rain.g.gain.setTargetAtTime(wetRain * 0.05 * V.effects, t, 0.3);
    // en yakın rakip
    let best = null, bd = 1e9;
    for (const o of others) { const d = Math.hypot(o.x - cam.x, o.z - cam.z); if (d < bd) { bd = d; best = o; } }
    if (best && bd < 120) {
      // doppler (kabaca)
      this.other.frequency.setTargetAtTime(best.rpm / 60 * 3 * (1 + (sp - best.u) * 0.001), t, 0.05);
      this.otherGain.gain.setTargetAtTime(0.06 * Math.max(0, 1 - bd / 120) * V.engine, t, 0.05);
    } else this.otherGain.gain.setTargetAtTime(0, t, 0.1);
  }

  beep(freq = 880, dur = 0.15, vol = 0.2) {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = freq; o.type = 'square';
    g.gain.value = vol * this.volumes.effects;
    g.gain.setTargetAtTime(0, this.ctx.currentTime + dur * 0.7, 0.02);
    o.connect(g); g.connect(this.master); o.start(); o.stop(this.ctx.currentTime + dur);
  }

  thud(intensity) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.value = 70;
    o.frequency.exponentialRampToValueAtTime(30, ctx.currentTime + 0.25);
    g.gain.value = Math.min(0.6, intensity * 0.03) * this.volumes.effects;
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
    o.connect(g); g.connect(this.master); o.start(); o.stop(ctx.currentTime + 0.32);
  }

  // Telsiz: kısa "klik" + Türkçe konuşma sentezi (varsa)
  radio(text, enabledVoice = true) {
    if (this.ctx) this.beep(1400, 0.05, 0.08);
    if (!enabledVoice || !('speechSynthesis' in window)) return;
    try {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'tr-TR'; u.rate = 1.08; u.volume = this.volumes.radio * this.volumes.master;
      const v = speechSynthesis.getVoices().find(v => v.lang?.toLowerCase().startsWith('tr'));
      if (v) u.voice = v;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch { /* ses yok */ }
  }
}
