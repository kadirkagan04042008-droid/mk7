// Girdi: klavye, oyun kumandası, dokunmatik (PC, tablet, telefon)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export const KEY_HELP = [
  ['W / ↑', 'Gaz'], ['S / ↓', 'Fren'], ['A D / ← →', 'Direksiyon'],
  ['Shift / E', 'Vites yükselt (manuel)'], ['Ctrl / Q', 'Vites düşür (manuel)'],
  ['Boşluk', 'Boost (batarya)'], ['F', 'Düz Mod (aktif aero, bölgede)'], ['O', 'Overtake Mode'],
  ['L', 'Pit hız sınırlayıcı'], ['P', 'Pit isteği / menüsü'], ['C', 'Kamera değiştir'],
  ['R', 'Telsiz menüsü'], ['B / N', 'Fren dengesi − / +'], ['M', 'Enerji modu'], ['Esc', 'Duraklat'],
];

export class Input {
  constructor(el) {
    this.keys = new Set();
    this.pressed = new Set();
    this.state = { throttle: 0, brake: 0, steer: 0, analog: false, boost: false, straightMode: false, shiftUp: false, shiftDown: false, reverse: false };
    this.steerSmooth = 0;
    this.touch = { steer: 0, throttle: 0, brake: 0, active: false, boost: false };
    this.tilt = { enabled: false, gamma: 0, base: null };
    this.mode = 'keyboard';
    this.sensitivity = 1;
    window.addEventListener('keydown', e => {
      if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
      if (!this.keys.has(e.code)) this.pressed.add(e.code);
      this.keys.add(e.code);
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      this.mode = 'keyboard';
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('deviceorientation', e => {
      if (!this.tilt.enabled) return;
      // yatay ekranda direksiyon için beta/gamma seçimi
      const landscape = (screen.orientation?.angle ?? window.orientation ?? 0) % 180 !== 0;
      const v = landscape ? e.beta * Math.sign(screen.orientation?.angle === 270 || window.orientation === -90 ? -1 : 1) : e.gamma;
      if (v == null) return;
      if (this.tilt.base == null) this.tilt.base = v;
      this.tilt.gamma = v - this.tilt.base;
    });
  }

  async enableTilt() {
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && DeviceOrientationEvent.requestPermission) {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') return false;
      }
      this.tilt.enabled = true; this.tilt.base = null; return true;
    } catch { return false; }
  }

  // Dokunmatik kontroller (index.html'deki #touch katmanı)
  bindTouch(root) {
    const zones = root.querySelectorAll('[data-t]');
    const active = new Map();
    const steerZone = root.querySelector('[data-t=steer]');
    const update = () => {
      let thr = 0, brk = 0, steer = 0, boost = false, any = false;
      for (const [, z] of active) {
        any = true;
        if (z.kind === 'throttle') thr = 1;
        if (z.kind === 'brake') brk = 1;
        if (z.kind === 'boost') boost = true;
        if (z.kind === 'steer') steer = z.value;
      }
      this.touch.throttle = thr; this.touch.brake = brk; this.touch.boost = boost;
      if (!this.tilt.enabled) this.touch.steer = steer;
      this.touch.active = this.touch.active || any;
    };
    const onDown = (ev) => {
      const t = ev.target.closest('[data-t]');
      if (!t) return;
      ev.preventDefault();
      this.mode = 'touch'; this.touch.active = true;
      const kind = t.dataset.t;
      if (['cam', 'pit', 'aero', 'ot', 'radio', 'pause', 'lim'].includes(kind)) { this.pressed.add('touch:' + kind); return; }
      const z = { kind, value: 0 };
      active.set(ev.pointerId, z);
      t.setPointerCapture?.(ev.pointerId);
      if (kind === 'steer') { this.steerFromPointer(ev, steerZone, z); }
      t.classList.add('on');
      update();
    };
    const onMove = (ev) => {
      const z = active.get(ev.pointerId);
      if (!z) return;
      if (z.kind === 'steer') { this.steerFromPointer(ev, steerZone, z); update(); }
    };
    const onUp = (ev) => {
      const z = active.get(ev.pointerId);
      if (!z) return;
      active.delete(ev.pointerId);
      root.querySelectorAll(`[data-t=${z.kind}]`).forEach(n => n.classList.remove('on'));
      update();
    };
    root.addEventListener('pointerdown', onDown, { passive: false });
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);
    zones.forEach(z => z.addEventListener('contextmenu', e => e.preventDefault()));
  }

  steerFromPointer(ev, zone, z) {
    const r = zone.getBoundingClientRect();
    const x = (ev.clientX - r.left) / r.width * 2 - 1;
    z.value = clamp(x * 1.25, -1, 1);
    const knob = zone.querySelector('i');
    if (knob) knob.style.transform = `translateX(${z.value * r.width * 0.38}px)`;
  }

  // Bir kerelik basma (kenar tetikleme)
  took(code) {
    if (this.pressed.has(code)) { this.pressed.delete(code); return true; }
    return false;
  }

  poll(dt, assists = {}) {
    const k = this.keys, s = this.state;
    let thr = (k.has('KeyW') || k.has('ArrowUp')) ? 1 : 0;
    let brk = (k.has('KeyS') || k.has('ArrowDown')) ? 1 : 0;
    let steerT = ((k.has('KeyD') || k.has('ArrowRight')) ? 1 : 0) - ((k.has('KeyA') || k.has('ArrowLeft')) ? 1 : 0);
    let analog = false;
    s.boost = k.has('Space');
    s.shiftUp = this.took('ShiftLeft') || this.took('ShiftRight') || this.took('KeyE');
    s.shiftDown = this.took('ControlLeft') || this.took('ControlRight') || this.took('KeyQ');
    // kumanda
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p || !p.connected) continue;
      const ax = p.axes[0] || 0;
      const dz = 0.08;
      const sx = Math.abs(ax) < dz ? 0 : Math.sign(ax) * (Math.abs(ax) - dz) / (1 - dz);
      const rt = p.buttons[7]?.value || 0, lt = p.buttons[6]?.value || 0;
      if (Math.abs(sx) > 0.01 || rt > 0.02 || lt > 0.02) {
        this.mode = 'gamepad';
        steerT = Math.sign(sx) * Math.pow(Math.abs(sx), 1.6);
        thr = Math.max(thr, rt); brk = Math.max(brk, lt);
        analog = true;
      }
      const b = (i) => p.buttons[i]?.pressed;
      this.padEdge ||= {};
      const edge = (i, code) => { if (b(i) && !this.padEdge[i]) this.pressed.add(code); this.padEdge[i] = b(i); };
      edge(5, 'ShiftLeft'); edge(4, 'ControlLeft'); edge(3, 'KeyC'); edge(1, 'KeyF'); edge(2, 'KeyO');
      edge(9, 'Escape'); edge(12, 'KeyP'); edge(13, 'KeyR'); edge(14, 'KeyB'); edge(15, 'KeyN'); edge(8, 'KeyL');
      if (b(0)) s.boost = true;
    }
    // dokunmatik
    if (this.touch.active) {
      if (this.touch.throttle) thr = 1;
      if (this.touch.brake) brk = 1;
      if (this.touch.boost) s.boost = true;
      if (this.tilt.enabled) { steerT = clamp(this.tilt.gamma / 28, -1, 1); analog = true; }
      else if (Math.abs(this.touch.steer) > 0.02) { steerT = this.touch.steer; analog = true; }
    }
    steerT *= this.sensitivity;
    // klavye direksiyonu: yumuşak yükselme
    if (!analog) {
      const rate = steerT === 0 ? 5.5 : (Math.sign(steerT) !== Math.sign(this.steerSmooth) ? 7 : 3.2);
      this.steerSmooth += clamp(steerT - this.steerSmooth, -rate * dt, rate * dt);
    } else this.steerSmooth = clamp(steerT, -1, 1);
    s.throttle = thr; s.brake = brk; s.steer = clamp(this.steerSmooth, -1, 1); s.analog = analog;
    // geri vites: fren tutulu ve neredeyse duruyorsa
    s.reverse = brk > 0.5 && k.has('KeyX');
    return s;
  }

  clearEdges() { this.pressed.clear(); }
}
