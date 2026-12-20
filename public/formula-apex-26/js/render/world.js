// Sahne: ışık, gökyüzü, hava, kameralar, efektler, kokpit
import * as THREE from 'three';
import { Sky } from '../../vendor/addons/objects/Sky.js';
import { RoomEnvironment } from '../../vendor/addons/environments/RoomEnvironment.js';
import { buildTrackScene } from './trackMesh.js';
import { createCar, updateCarVisual } from './carModel.js';
import { COMPOUNDS, REV_LIMIT, MAX_STEER } from '../physics.js';

export const CAMERA_MODES = [
  { id: 'chase', name: 'Takip' },
  { id: 'chaseFar', name: 'Uzak takip' },
  { id: 'tcam', name: 'T-kamera' },
  { id: 'cockpit', name: 'Kokpit' },
  { id: 'helmet', name: 'Kask' },
  { id: 'nose', name: 'Burun' },
  { id: 'wing', name: 'Ön kanat' },
  { id: 'tv', name: 'TV yayını' },
  { id: 'free', name: 'Serbest' },
  { id: 'rear', name: 'Arka görüş' },
];

export class World {
  constructor(renderer, opts) {
    this.renderer = renderer;
    this.opts = opts;
    this.track = opts.track;
    this.session = opts.session;
    this.settings = opts.settings;
    this.quality = opts.settings.quality || 'high';
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.settings.fov || 62, 1, 0.05, 9000);
    this.camMode = this.settings.camMode || 'chase';
    this.camState = { pos: new THREE.Vector3(), look: new THREE.Vector3(), init: false, shake: 0 };
    this.freeCam = { yaw: 0, pitch: -0.3, dist: 18 };
    this.cars = [];
    this.tmp = new THREE.Vector3();
    this.time = 0;
    this.setupEnvironment();
    const teamsOrdered = Object.values(opts.teams);
    const night = !!opts.round?.night || this.settings.timeOfDay === 'night';
    this.night = night;
    const built = buildTrackScene(this.track, renderer, { quality: this.quality, wet: this.session.wet, teams: teamsOrdered, night });
    this.scene.add(built.group);
    this.startLights = built.startLights;
    this.trackReport = built.report;
    this.asphaltMat = built.materials.asphaltMat;
    this.setupEffects();
    this.setupTVCams();
  }

  async loadCars(manifest) {
    for (const e of this.session.entries) {
      const model = await createCar(e.team, e.driver, manifest);
      model.setCompound(e.car.compound);
      this.scene.add(model.root);
      this.cars.push({ entry: e, model, lastCompound: e.car.compound });
    }
    this.playerCar = this.cars.find(c => c.entry.isPlayer) || this.cars[0];
    this.buildCockpit();
  }

  setupEnvironment() {
    const r = this.renderer;
    const scene = this.scene;
    const night = this.opts.round?.night || this.settings.timeOfDay === 'night';
    const twilight = this.opts.round?.twilight || this.settings.timeOfDay === 'dusk';
    const clouds = this.session.weather.clouds;
    // Gökyüzü
    const sky = new Sky();
    sky.scale.setScalar(8000);
    const u = sky.material.uniforms;
    u.turbidity.value = 4 + clouds * 10;
    u.rayleigh.value = night ? 0.2 : 1.6 - clouds * 0.8;
    u.mieCoefficient.value = 0.005;
    u.mieDirectionalG.value = 0.8;
    const elev = night ? -6 : twilight ? 3 : 38;
    const az = 140;
    const sun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elev), THREE.MathUtils.degToRad(az));
    u.sunPosition.value.copy(sun);
    scene.add(sky);
    this.sky = sky;
    // Ortam yansıması (karbon ve boya yansımaları için)
    const pm = new THREE.PMREMGenerator(r);
    this.envMap = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = this.envMap;
    scene.environmentIntensity = night ? 0.25 : 0.55 - clouds * 0.2;
    // Işıklar
    const hemi = new THREE.HemisphereLight(night ? 0x334466 : 0xcfe6ff, night ? 0x111111 : 0x4a5a3a, night ? 0.9 : 1.1 - clouds * 0.3);
    scene.add(hemi);
    const dir = new THREE.DirectionalLight(night ? 0xdfe8ff : (twilight ? 0xffc48a : 0xfff3e0), night ? 1.6 : (twilight ? 2.2 : 3.0 - clouds * 1.8));
    dir.position.copy(night ? new THREE.Vector3(0.2, 1, 0.3) : sun).multiplyScalar(400);
    dir.castShadow = this.quality !== 'low';
    const sm = this.quality === 'high' ? 2048 : 1024;
    dir.shadow.mapSize.set(sm, sm);
    const sc = dir.shadow.camera; sc.left = -60; sc.right = 60; sc.top = 60; sc.bottom = -60; sc.near = 10; sc.far = 900;
    dir.shadow.bias = -0.0004; dir.shadow.normalBias = 0.03;
    scene.add(dir); scene.add(dir.target);
    this.sun = dir; this.sunDir = dir.position.clone().normalize();
    // Sis
    const fogCol = night ? 0x0a0d14 : new THREE.Color(0xbfd3e6).lerp(new THREE.Color(0x8a9096), clouds).getHex();
    scene.fog = new THREE.Fog(fogCol, 300, night ? 1800 : 3500 - clouds * 1500 - this.session.wet * 1200);
    if (night) scene.background = new THREE.Color(0x05070c);
    r.toneMappingExposure = night ? 0.9 : twilight ? 0.8 : 0.95 - clouds * 0.15;
  }

  setupEffects() {
    // Lastik dumanı / su sıçraması / kıvılcım: tek bir nokta bulutu havuzu
    const max = this.quality === 'low' ? 300 : 1200;
    this.particles = { max, pos: new Float32Array(max * 3), vel: new Float32Array(max * 3), life: new Float32Array(max), kind: new Uint8Array(max), next: 0 };
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.particles.pos, 3));
    const col = new Float32Array(max * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const tex = (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'); const gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); })();
    const m = new THREE.PointsMaterial({ size: 1.6, map: tex, vertexColors: true, transparent: true, depthWrite: false, opacity: 0.55 });
    this.pointCloud = new THREE.Points(g, m);
    this.pointCloud.frustumCulled = false;
    this.scene.add(this.pointCloud);
    // Yağmur
    const rc = this.quality === 'low' ? 1500 : 5000;
    const rg = new THREE.BufferGeometry();
    const rp = new Float32Array(rc * 6);
    for (let k = 0; k < rc; k++) { const x = (Math.random() - 0.5) * 80, y = Math.random() * 40, z = (Math.random() - 0.5) * 80; rp.set([x, y, z, x, y - 0.6, z], k * 6); }
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0x9fb4c8, transparent: true, opacity: 0.45 }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.scene.add(this.rain);
  }

  emit(kind, x, y, z, vx, vy, vz, life) {
    const p = this.particles;
    const k = p.next; p.next = (p.next + 1) % p.max;
    p.pos[k * 3] = x; p.pos[k * 3 + 1] = y; p.pos[k * 3 + 2] = z;
    p.vel[k * 3] = vx; p.vel[k * 3 + 1] = vy; p.vel[k * 3 + 2] = vz;
    p.life[k] = life; p.kind[k] = kind;
  }

  updateEffects(dt) {
    const p = this.particles;
    const col = this.pointCloud.geometry.attributes.color.array;
    for (let k = 0; k < p.max; k++) {
      if (p.life[k] <= 0) { p.pos[k * 3 + 1] = -1e5; continue; }
      p.life[k] -= dt;
      const kind = p.kind[k];
      p.vel[k * 3 + 1] += (kind === 2 ? -9.8 : 0.6) * dt;
      for (let c = 0; c < 3; c++) p.pos[k * 3 + c] += p.vel[k * 3 + c] * dt;
      const fade = Math.min(1, p.life[k]);
      if (kind === 0) { col[k * 3] = col[k * 3 + 1] = col[k * 3 + 2] = 0.85 * fade; } // duman
      else if (kind === 1) { col[k * 3] = 0.75 * fade; col[k * 3 + 1] = 0.8 * fade; col[k * 3 + 2] = 0.85 * fade; } // su
      else { col[k * 3] = 1.0 * fade; col[k * 3 + 1] = 0.6 * fade; col[k * 3 + 2] = 0.2 * fade; } // kıvılcım
    }
    this.pointCloud.geometry.attributes.position.needsUpdate = true;
    this.pointCloud.geometry.attributes.color.needsUpdate = true;
    // araç kaynaklı efektler
    for (const c of this.cars) {
      const car = c.entry.car;
      const camD = this.camera.position.distanceTo(c.model.root.position);
      if (camD > 250) continue;
      const cy = Math.cos(car.yaw), sy = Math.sin(car.yaw);
      for (let k = 0; k < 4; k++) {
        const px = k < 2 ? 1.84 : -1.56, py = k % 2 === 0 ? -0.8 : 0.8;
        const wx = car.x + cy * px - sy * py, wz = car.z + sy * px + cy * py;
        if ((car.slip[k] > 0.55 || car.locked[k]) && car.speed > 6 && Math.random() < 0.6) this.emit(0, wx, car.y + 0.2, wz, (Math.random() - 0.5) * 2, 0.8, (Math.random() - 0.5) * 2, 1.6);
        if (car.wet > 0.2 && car.speed > 20 && k >= 2 && Math.random() < car.wet * 0.9) this.emit(1, wx - cy * 0.5, car.y + 0.3, wz - sy * 0.5, -cy * car.speed * 0.25 + (Math.random() - 0.5) * 3, 1 + Math.random(), -sy * car.speed * 0.25 + (Math.random() - 0.5) * 3, 0.9);
        if (['gravel', 'grass'].includes(car.surf[k]) && car.speed > 8 && Math.random() < 0.3) this.emit(0, wx, car.y + 0.1, wz, 0, 0.6, 0, 1.0);
      }
      if ((car.wallHit > 0.3 || (car.heave !== 0 && car.speed > 70 && Math.random() < 0.08)) && Math.random() < 0.7) {
        for (let n = 0; n < 4; n++) this.emit(2, car.x - cy * 1.5, car.y + 0.05, car.z - sy * 1.5, -cy * car.speed * 0.6 + (Math.random() - 0.5) * 6, 1 + Math.random() * 2, -sy * car.speed * 0.6 + (Math.random() - 0.5) * 6, 0.5);
      }
    }
    // yağmur
    const rainI = this.session.weather.rainNow;
    this.rain.visible = rainI > 0.05;
    if (this.rain.visible) {
      const pos = this.rain.geometry.attributes.position.array;
      const fall = (18 + rainI * 10) * dt;
      for (let k = 0; k < pos.length; k += 6) {
        pos[k + 1] -= fall; pos[k + 4] -= fall;
        if (pos[k + 1] < -2) { pos[k + 1] += 40; pos[k + 4] += 40; }
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
      this.rain.position.copy(this.camera.position).setY(this.camera.position.y - 15);
      this.rain.material.opacity = 0.2 + rainI * 0.4;
    }
    // ıslak asfalt
    const w = this.session.wet;
    this.asphaltMat.roughness = 0.92 - w * 0.7;
    this.asphaltMat.color.setScalar(1 - w * 0.35);
  }

  // Dinamik yarış çizgisi (sürüş yardımı): yeşil = gaz, sarı = bırak, kırmızı = fren
  setRacingLine(profile, visible) {
    if (this.racingLine) { this.scene.remove(this.racingLine); this.racingLine.geometry.dispose(); this.racingLine = null; }
    if (!visible || !profile) return;
    const t = this.track, N = t.N;
    const pos = [], col = [], idx = [];
    const step = 1;
    let k = 0;
    for (let i = 0; i <= N; i += step) {
      const j = i % N;
      const a = t.frameAt(j * t.ds, t.lineOff[j] - 0.35), b = t.frameAt(j * t.ds, t.lineOff[j] + 0.35);
      pos.push(a.x, a.y + 0.045, a.z, b.x, b.y + 0.045, b.z);
      const ahead = profile[(j + 6) % N];
      const dv = ahead - profile[j];
      const c = dv < -1.2 ? [0.95, 0.12, 0.1] : dv < -0.3 ? [0.95, 0.8, 0.1] : [0.15, 0.85, 0.3];
      col.push(...c, ...c);
      if (k > 0) idx.push(2 * k - 2, 2 * k, 2 * k - 1, 2 * k - 1, 2 * k, 2 * k + 1);
      k++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.racingLine = new THREE.Mesh(g, m);
    this.racingLine.renderOrder = 2;
    this.scene.add(this.racingLine);
  }

  setupTVCams() {
    this.tvCams = [];
    const t = this.track;
    for (let s = 0; s < t.L; s += 260) {
      const i = t.idx(s);
      const side = t.kappa[t.idx(s + 120)] > 0 ? 1 : -1;
      const off = (side < 0 ? t.edgeL[i] : t.edgeR[i]) + 10;
      const f = t.frameAt(s, side * off);
      this.tvCams.push({ s, pos: new THREE.Vector3(f.x, f.y + 7 + Math.random() * 6, f.z) });
    }
  }

  buildCockpit() {
    // Kokpit (kamera uzayı: -z ileri, +y yukarı; göz ~1,02 m yükseklikte).
    // Direksiyon ve kokpit parçaları GEÇİCİ yer tutucudur; Tripo direksiyon modeli hazır olunca değiştirilecek.
    const g = new THREE.Group();
    const team = this.playerCar?.entry.team;
    const carbon = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.38, metalness: 0.35 });
    const paintM = new THREE.MeshPhysicalMaterial({ color: team?.colors.primary || '#c00', roughness: 0.3, metalness: 0.2, clearcoat: 0.8 });
    const grip = new THREE.MeshStandardMaterial({ color: 0x202022, roughness: 0.95 });
    const tube = (a, b, r, mat) => {
      const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b);
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, A.distanceTo(B), 12), mat);
      m.position.copy(A).add(B).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
      return m;
    };
    // burun: göz önünde aşağı eğimli
    const noseShape = new THREE.Shape();
    noseShape.moveTo(-0.27, 0); noseShape.lineTo(0.27, 0); noseShape.lineTo(0.12, -2.6); noseShape.lineTo(-0.12, -2.6); noseShape.closePath();
    const noseG = new THREE.ExtrudeGeometry(noseShape, { depth: 0.12, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.04, bevelSegments: 2 });
    noseG.rotateX(Math.PI / 2);
    const nose = new THREE.Mesh(noseG, paintM);
    nose.position.set(0, -0.3, -0.55); nose.rotation.x = -0.17;
    g.add(nose);
    // kokpit kenarları (monokok)
    for (const s of [-1, 1]) {
      const side = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.1, 1.1), paintM);
      side.position.set(s * 0.36, -0.24, -0.25); side.rotation.z = s * 0.12;
      g.add(side);
    }
    const dashCowl = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.08, 0.3), carbon);
    dashCowl.position.set(0, -0.36, -0.72); g.add(dashCowl);
    // halo: başın üstündeki çember ve öndeki orta direk
    const hoop = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.36, -0.05, 0.25), new THREE.Vector3(-0.3, 0.14, -0.15), new THREE.Vector3(0, 0.19, -0.42), new THREE.Vector3(0.3, 0.14, -0.15), new THREE.Vector3(0.36, -0.05, 0.25),
    ]);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(hoop, 32, 0.024, 8), carbon));
    g.add(tube([0, 0.19, -0.42], [0, -0.18, -0.86], 0.026, carbon));
    // direksiyon
    const wheel = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.13, 0.04), carbon); wheel.add(body);
    for (const s of [-1, 1]) { const h = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.03, 0.15, 12), grip); h.position.set(s * 0.155, -0.012, 0); h.rotation.z = s * 0.18; wheel.add(h); }
    this.dashCanvas = document.createElement('canvas'); this.dashCanvas.width = 256; this.dashCanvas.height = 128;
    this.dashTex = new THREE.CanvasTexture(this.dashCanvas); this.dashTex.colorSpace = THREE.SRGBColorSpace;
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.065), new THREE.MeshBasicMaterial({ map: this.dashTex }));
    screen.position.set(0, 0.012, 0.021); wheel.add(screen);
    const knobM = new THREE.MeshStandardMaterial({ color: 0xbfbfbf, metalness: 0.8, roughness: 0.3 });
    for (const [x, y] of [[-0.09, -0.042], [0.09, -0.042], [-0.045, -0.052], [0.045, -0.052]]) { const k = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.012, 12), knobM); k.rotation.x = Math.PI / 2; k.position.set(x, y, 0.024); wheel.add(k); }
    [0xff3030, 0x30a0ff, 0xffd000, 0x30ff60].forEach((c, k) => { const b = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.008, 10), new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.4 })); b.rotation.x = Math.PI / 2; b.position.set((k < 2 ? -1 : 1) * 0.1, 0.042 - (k % 2) * 0.024, 0.024); wheel.add(b); });
    const glove = new THREE.MeshStandardMaterial({ color: team?.colors.secondary || '#333', roughness: 0.85 });
    for (const s of [-1, 1]) {
      const hnd = new THREE.Mesh(new THREE.SphereGeometry(0.038, 12, 10), glove); hnd.scale.set(1, 1.35, 0.95); hnd.position.set(s * 0.155, 0.0, 0.025); wheel.add(hnd);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.32, 10), glove); arm.position.set(s * 0.2, -0.06, 0.17); arm.rotation.x = 1.25; arm.rotation.z = -s * 0.35; wheel.add(arm);
    }
    for (const s of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.08, 0.005), carbon); p.position.set(s * 0.075, 0.02, -0.03); wheel.add(p); }
    wheel.position.set(0, -0.24, -0.47);
    wheel.rotation.x = -0.32;
    g.add(wheel);
    this.cockpitWheel = wheel;
    g.visible = false;
    this.cockpit = g;
    this.camera.add(g);
    this.scene.add(this.camera);
    // aynalar (arka görüş render hedefi)
    this.mirrorRT = new THREE.WebGLRenderTarget(320, 120);
    this.mirrorCam = new THREE.PerspectiveCamera(40, 320 / 120, 0.5, 1500);
    if (this.quality !== 'low') {
      for (const s of [-1, 1]) {
        const housing = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.075, 0.04), paintM);
        housing.position.set(s * 0.5, -0.13, -0.6); housing.rotation.y = -s * 0.25; g.add(housing);
        const mm = new THREE.Mesh(new THREE.PlaneGeometry(0.17, 0.06), new THREE.MeshBasicMaterial({ map: this.mirrorRT.texture }));
        mm.position.set(s * 0.5 + s * 0.004, -0.13, -0.578); mm.scale.x = -1; mm.rotation.y = -s * 0.25;
        mm.renderOrder = 3;
        g.add(mm);
        if (s < 0) this.mirrorL = mm; else this.mirrorR = mm;
      }
    }
  }

  drawDash(entry) {
    const c = this.dashCanvas, g = c.getContext('2d'), car = entry.car;
    g.fillStyle = '#05070a'; g.fillRect(0, 0, 256, 128);
    // devir LED'leri
    const frac = (car.rpm - 9000) / (REV_LIMIT - 9000);
    for (let k = 0; k < 15; k++) {
      const on = frac * 15 > k;
      g.fillStyle = on ? (k < 5 ? '#20ff40' : k < 10 ? '#ff2020' : '#8040ff') : '#1a1a1a';
      g.beginPath(); g.arc(14 + k * 16.4, 10, 6, 0, 6.3); g.fill();
    }
    g.fillStyle = '#fff'; g.font = 'bold 54px monospace'; g.textAlign = 'center';
    g.fillText(car.u < -0.5 ? 'R' : String(car.gear), 128, 76);
    g.font = 'bold 22px monospace'; g.textAlign = 'left';
    g.fillText(String(Math.max(0, Math.round(car.kph))), 8, 50);
    g.font = '13px monospace';
    g.fillStyle = '#8cf'; g.fillText(`BAT ${Math.round(car.battery / car.batteryMax * 100)}%`, 8, 74);
    g.fillStyle = car.aeroMode === 'straight' ? '#3f6' : '#aaa'; g.fillText(car.aeroMode === 'straight' ? 'DÜZ' : 'VİRAJ', 8, 92);
    g.fillStyle = '#fc6'; g.fillText(`BB ${(car.setup.brakeBias * 100).toFixed(1)}`, 8, 110);
    g.textAlign = 'right'; g.fillStyle = '#fff';
    const lt = this.session.state === 'racing' ? this.session.raceTime - entry.lapStart : 0;
    g.fillText(fmtTime(lt), 248, 50);
    const delta = entry.bestLap && this.session.state === 'racing' ? lt - entry.bestLap * (car.s / this.track.L) : 0;
    g.fillStyle = delta > 0 ? '#ff5050' : '#40ff70'; g.fillText((delta >= 0 ? '+' : '') + delta.toFixed(2), 248, 70);
    g.fillStyle = '#ccc'; g.fillText(`Y ${car.fuel.toFixed(1)}kg`, 248, 92);
    const tt = car.tyreTemp.map(Math.round);
    g.fillText(`${tt[0]} ${tt[1]}`, 248, 110); g.fillText(`${tt[2]} ${tt[3]}`, 248, 124);
    if (car.pitLimiter) { g.fillStyle = '#ff0'; g.textAlign = 'center'; g.fillText('PIT LİMİT', 128, 120); }
    if (car.overtakeMode) { g.fillStyle = '#f0f'; g.textAlign = 'center'; g.fillText('OVERTAKE', 128, 104); }
    this.dashTex.needsUpdate = true;
  }

  setCamMode(id) { this.camMode = id; this.camState.init = false; }
  cycleCam(dir = 1) {
    const ids = CAMERA_MODES.map(m => m.id);
    const k = (ids.indexOf(this.camMode) + dir + ids.length) % ids.length;
    this.setCamMode(ids[k]);
    return CAMERA_MODES[k].name;
  }

  updateCamera(dt, target) {
    const cam = this.camera, st = this.camState;
    const car = target.entry.car;
    const yaw = car.yaw;
    const fx = Math.cos(yaw), fz = Math.sin(yaw);
    const rx = -fz, rz = fx;
    const mode = this.camMode;
    const shakeAmt = (this.settings.camShake ?? 0.5) * (Math.min(1, car.speed / 90) * 0.012 + (car.heave ? 0.02 : 0) + car.wallHit * 0.2);
    const sh = () => (Math.random() - 0.5) * shakeAmt;
    this.cockpit && (this.cockpit.visible = (mode === 'cockpit' || mode === 'helmet'));
    const inCockpit = mode === 'cockpit' || mode === 'helmet';
    // kokpit görünümünde aracın kendi gövdesi gizlenir (tekerlekler ve ön kanat görünür kalır)
    for (const c of this.cars) c.model.body.visible = !(inCockpit && c === target);
    if (this.mirrorL) this.mirrorL.visible = this.mirrorR.visible = this.settings.mirrors !== false;
    const baseFov = this.settings.fov || 62;
    let fov = baseFov;
    const lerpK = (k) => 1 - Math.exp(-k * dt);
    const up = new THREE.Vector3(0, 1, 0);
    const pitch = car.pitch, roll = car.roll;
    const local = (fwd, side, h) => new THREE.Vector3(car.x + fx * fwd + rx * side, car.y + h + car.heave, car.z + fz * fwd + rz * side);
    if (mode === 'chase' || mode === 'chaseFar') {
      const dist = (mode === 'chase' ? 7.5 : 13) * (this.settings.camDist ?? 1);
      const h = (mode === 'chase' ? 2.3 : 4.0) * (this.settings.camHeight ?? 1);
      // hız vektörünü yumuşakça takip et
      const desired = local(-dist, 0, h);
      if (!st.init) { st.pos.copy(desired); st.init = true; }
      st.pos.lerp(desired, lerpK(8));
      // zemin altına inmesin
      const ground = this.track.locate(st.pos.x, st.pos.z, car.ti);
      st.pos.y = Math.max(st.pos.y, ground.y + 0.8);
      cam.position.copy(st.pos);
      cam.up.copy(up);
      cam.lookAt(local(4, 0, 0.9));
      fov = baseFov + Math.min(10, car.speed * 0.08);
    } else if (mode === 'tcam' || mode === 'cockpit' || mode === 'helmet' || mode === 'nose' || mode === 'wing' || mode === 'rear') {
      const cfg = { tcam: [-0.25, 0, 1.38, 0], cockpit: [-0.2, 0, 1.02, 0], helmet: [-0.18, 0, 1.06, 0], nose: [1.6, 0, 0.65, 0], wing: [2.5, 0.62, 0.3, 0], rear: [-0.5, 0, 1.3, Math.PI] }[mode];
      const pos = local(cfg[0], cfg[1], cfg[2] * (mode === 'cockpit' || mode === 'helmet' ? (this.settings.camHeight ?? 1) : 1));
      cam.position.copy(pos).add(new THREE.Vector3(sh(), sh(), sh()));
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-roll, -yaw - Math.PI / 2 + cfg[3], 0, 'YXZ'));
      // pitch uygula (burun yukarı = pozitif)
      const qp = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -pitch);
      cam.quaternion.copy(q).multiply(qp);
      if (mode === 'helmet') {
        // baş hareketi: yanal ivmeye eğilme
        const lean = THREE.MathUtils.clamp(car.ay * -0.006 * (this.settings.headMove ?? 1), -0.12, 0.12);
        cam.rotateZ(lean);
        cam.rotateY(THREE.MathUtils.clamp(car.steer * 0.08, -0.1, 0.1));
      }
      fov = mode === 'cockpit' || mode === 'helmet' ? baseFov + 4 : baseFov + 6;
      if (this.cockpitWheel) this.cockpitWheel.rotation.z = -car.steerAngle / MAX_STEER * 1.4;
    } else if (mode === 'tv') {
      // en yakın önündeki TV kamerası
      let best = null, bd = Infinity;
      for (const c of this.tvCams) {
        let g = c.s - car.s; if (g < -this.track.L / 2) g += this.track.L; if (g > this.track.L / 2) g -= this.track.L;
        if (g > -120 && g < 200) { const d = Math.abs(g - 40); if (d < bd) { bd = d; best = c; } }
      }
      if (!best) best = this.tvCams[0];
      cam.position.copy(best.pos);
      cam.up.copy(up);
      cam.lookAt(local(0, 0, 0.6));
      const d = cam.position.distanceTo(target.model.root.position);
      fov = THREE.MathUtils.clamp(2 * Math.atan(9 / d) * 180 / Math.PI, 4, 60);
    } else if (mode === 'free') {
      const f = this.freeCam;
      const c = target.model.root.position;
      cam.position.set(c.x + Math.cos(f.yaw) * Math.cos(f.pitch) * f.dist, c.y + 1 - Math.sin(f.pitch) * f.dist, c.z + Math.sin(f.yaw) * Math.cos(f.pitch) * f.dist);
      cam.up.copy(up);
      cam.lookAt(c.x, c.y + 0.8, c.z);
    }
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * lerpK(4); cam.updateProjectionMatrix(); }
    // gölge kamerası oyuncu aracını takip eder
    const p = target.model.root.position;
    this.sun.target.position.copy(p);
    this.sun.position.copy(p).add(this.sunDir.clone().multiplyScalar(300));
  }

  render(dt, target) {
    this.time += dt;
    for (const c of this.cars) {
      const d = this.camera.position.distanceTo(c.model.root.position);
      updateCarVisual(c.model, c.entry.car, dt, d);
      if (c.entry.car.compound !== c.lastCompound) { c.model.setCompound(c.entry.car.compound); c.lastCompound = c.entry.car.compound; }
      // pit stop tekerlek animasyonu
      const ps = c.entry.pitService;
      if (ps) {
        const off = ps.phase === 'wheelsOff' ? Math.min(1.2, (ps.t - 0.4) * 4) : ps.phase === 'wheelsOn' ? Math.max(0, 1.2 - (ps.t - ps.total * 0.45) * 4) : 0;
        c.entry.car.pitStopWheelOff = [off, off, off, off];
        c.model.root.position.y += ps.phase === 'jackUp' || ps.phase === 'wheelsOff' || ps.phase === 'wheelsOn' ? 0.08 : 0;
      } else c.entry.car.pitStopWheelOff = null;
    }
    this.updateCamera(dt, target);
    this.updateEffects(dt);
    if (this.startLights) this.startLights.set(this.session.state === 'lights' ? this.session.lights : 0);
    if ((this.camMode === 'cockpit' || this.camMode === 'helmet') && this.cockpit) {
      this.drawDash(target.entry);
      // aynalar: 2 karede bir
      if (this.quality !== 'low' && this.settings.mirrors !== false && (this._mirrorTick = (this._mirrorTick || 0) + 1) % 2 === 0) {
        const car = target.entry.car;
        this.mirrorCam.position.set(car.x, car.y + 1.0, car.z);
        this.mirrorCam.lookAt(car.x - Math.cos(car.yaw) * 20, car.y + 0.8, car.z - Math.sin(car.yaw) * 20);
        this.cockpit.visible = false;
        this.renderer.setRenderTarget(this.mirrorRT);
        this.renderer.render(this.scene, this.mirrorCam);
        this.renderer.setRenderTarget(null);
        this.cockpit.visible = true;
      }
    }
    this.renderer.render(this.scene, this.camera);
  }

  resize(w, h) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}

export function fmtTime(t) {
  if (t == null || !Number.isFinite(t)) return '--:--.---';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
