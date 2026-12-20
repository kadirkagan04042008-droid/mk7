// Araç modelleri.
// ÖNEMLİ: Burada üretilen prosedürel araç YALNIZCA GEÇİCİ YER TUTUCUDUR.
// Nihai görsel araçlar Tripo Studio MCP ile üretilip assets/cars/<takım>.glb olarak
// eklendiğinde (assets/manifest.json -> status "ready") otomatik olarak GLB yüklenir.
import * as THREE from 'three';
import { GLTFLoader } from '../../vendor/addons/loaders/GLTFLoader.js';
import { COMPOUNDS } from '../physics.js';
import { textSprite } from './textures.js';

const loader = new GLTFLoader();
const glbCache = new Map();

const CARBON = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.35, metalness: 0.3 });
const RUBBER = new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.9 });
const RIM = new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.3, metalness: 0.9 });
const HALO = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.4, metalness: 0.5 });

function paint(hex) {
  return new THREE.MeshPhysicalMaterial({ color: hex, roughness: 0.32, metalness: 0.25, clearcoat: 0.8, clearcoatRoughness: 0.15 });
}

function extrudeSide(points, width, mat) {
  const sh = new THREE.Shape();
  sh.moveTo(points[0][0], points[0][1]);
  for (let k = 1; k < points.length; k++) sh.lineTo(points[k][0], points[k][1]);
  const g = new THREE.ExtrudeGeometry(sh, { depth: width, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.05, bevelSegments: 3, curveSegments: 4 });
  g.translate(0, 0, -width / 2);
  return new THREE.Mesh(g, mat);
}

function extrudeTop(points, height, mat, y0) {
  const sh = new THREE.Shape();
  sh.moveTo(points[0][0], points[0][1]);
  for (let k = 1; k < points.length; k++) sh.lineTo(points[k][0], points[k][1]);
  const g = new THREE.ExtrudeGeometry(sh, { depth: height, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.06, bevelSegments: 3 });
  g.rotateX(Math.PI / 2);
  g.translate(0, y0 + height, 0);
  return new THREE.Mesh(g, mat);
}

function wing(span, chord, thick, mat, angle = 0) {
  const g = new THREE.BoxGeometry(chord, thick, span);
  const m = new THREE.Mesh(g, mat);
  m.rotation.z = angle;
  return m;
}

export function createPlaceholderCar(team, driver, opts = {}) {
  const root = new THREE.Group();
  root.name = `car-${team.id}`;
  const body = new THREE.Group();
  root.add(body);
  const primary = paint(team.colors.primary);
  const secondary = paint(team.colors.secondary);
  const accent = paint(team.colors.accent || '#000000');
  const detail = [];
  // Ana gövde (yan profil): x ileri, y yukarı
  const tub = extrudeSide([[-2.25, 0.12], [-2.3, 0.62], [-1.6, 0.98], [-0.35, 1.0], [0.05, 0.82], [0.9, 0.66], [1.9, 0.46], [2.75, 0.30], [2.95, 0.22], [2.75, 0.12]], 0.5, primary);
  body.add(tub);
  // Yan kasalar (sidepod) — üstten profil
  const pod = extrudeTop([[-1.75, -0.62], [-0.2, -0.78], [0.55, -0.74], [0.75, -0.5], [0.75, 0.5], [0.55, 0.74], [-0.2, 0.78], [-1.75, 0.62]], 0.38, primary, 0.17);
  body.add(pod);
  const podTop = extrudeTop([[-1.6, -0.5], [0.4, -0.7], [0.62, -0.45], [0.62, 0.45], [0.4, 0.7], [-1.6, 0.5]], 0.04, secondary, 0.56);
  body.add(podTop);
  // Motor kapağı ve yüzgeç
  const fin = extrudeSide([[-2.25, 0.95], [-2.25, 1.12], [-0.6, 1.08], [-0.6, 0.98]], 0.02, secondary);
  body.add(fin);
  const airbox = extrudeSide([[-0.45, 0.98], [-0.25, 1.22], [0.05, 1.22], [0.12, 0.95]], 0.32, primary);
  body.add(airbox);
  // Zemin (floor) ve difüzör
  const floor = new THREE.Mesh(new THREE.BoxGeometry(4.0, 0.04, 1.6), CARBON);
  floor.position.set(-0.4, 0.07, 0); body.add(floor);
  const diff = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.25, 1.0), CARBON);
  diff.position.set(-2.55, 0.18, 0); diff.rotation.z = -0.35; body.add(diff);
  // Kokpit açıklığı + sürücü kaskı
  const cockpit = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.12, 0.46), CARBON);
  cockpit.position.set(-0.05, 0.95, 0); body.add(cockpit);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), paint(team.colors.secondary));
  helmet.position.set(-0.15, 1.05, 0); body.add(helmet);
  const visor = new THREE.Mesh(new THREE.SphereGeometry(0.152, 16, 8, -0.9, 1.8, 1.1, 0.5), new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.1, metalness: 0.8 }));
  visor.position.copy(helmet.position); visor.rotation.y = 0; body.add(visor);
  // Halo
  const haloCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.55, 0.95, -0.36), new THREE.Vector3(-0.2, 1.22, -0.3), new THREE.Vector3(0.25, 1.24, 0), new THREE.Vector3(-0.2, 1.22, 0.3), new THREE.Vector3(-0.55, 0.95, 0.36),
  ]);
  const halo = new THREE.Mesh(new THREE.TubeGeometry(haloCurve, 24, 0.035, 8), HALO);
  body.add(halo);
  const haloPillar = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.04, 0.4, 8), HALO);
  haloPillar.position.set(0.32, 1.02, 0); haloPillar.rotation.z = 0.5; body.add(haloPillar);
  // Ön kanat
  const fw = new THREE.Group();
  for (let k = 0; k < 3; k++) { const e = wing(1.95, 0.32 - k * 0.07, 0.025, k === 0 ? CARBON : primary, -0.05 - k * 0.12); e.position.set(2.82 - k * 0.2, 0.1 + k * 0.06, 0); fw.add(e); }
  for (const s of [-1, 1]) { const ep = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.26, 0.025), secondary); ep.position.set(2.65, 0.16, s * 0.98); fw.add(ep); }
  root.add(fw); // gövde gizlense de (kokpit kamerası) ön kanat görünür
  const frontFlap = fw.children[2];
  // Arka kanat
  const rw = new THREE.Group();
  const rMain = wing(1.0, 0.34, 0.03, CARBON, 0.06); rMain.position.set(-2.62, 0.98, 0); rw.add(rMain);
  const rFlap = wing(1.0, 0.24, 0.025, primary, 0.35); rFlap.position.set(-2.45, 1.1, 0); rw.add(rFlap);
  for (const s of [-1, 1]) { const ep = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.62, 0.025), secondary); ep.position.set(-2.55, 0.84, s * 0.51); rw.add(ep); }
  const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.5, 0.03), CARBON); pylon.position.set(-2.45, 0.72, 0); rw.add(pylon);
  const beam = wing(0.9, 0.18, 0.02, CARBON, 0.1); beam.position.set(-2.55, 0.45, 0); rw.add(beam);
  // Yağmur ışığı
  const rainLightM = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff0000, emissiveIntensity: 0 });
  const rainLight = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 0.16), rainLightM);
  rainLight.position.set(-2.92, 0.45, 0); rw.add(rainLight);
  body.add(rw);
  // Numara ve takım adı (sponsor logosu değil)
  const numTex = textSprite(String(driver.number), team.colors.secondary === '#ffffff' ? '#000' : '#fff', 'rgba(0,0,0,0)', 128, 128);
  const numM = new THREE.MeshBasicMaterial({ map: numTex, transparent: true });
  const num = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), numM);
  num.position.set(1.7, 0.53, 0); num.rotation.x = -Math.PI / 2 + 0.18; num.rotation.z = -Math.PI / 2; body.add(num);
  for (const s of [-1, 1]) {
    const nm = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.18), new THREE.MeshBasicMaterial({ map: textSprite(team.name.toUpperCase(), '#fff', 'rgba(0,0,0,0)', 512, 96), transparent: true }));
    nm.position.set(-0.6, 0.42, s * 0.79); nm.rotation.y = s > 0 ? 0 : Math.PI; body.add(nm); detail.push(nm);
  }
  // Tekerlekler
  const wheels = [];
  const wheelPos = [[1.84, 0.8], [1.84, -0.8], [-1.56, 0.8], [-1.56, -0.8]]; // FL(sol= -z?) — fizik: sol py=-tw/2
  const tyreG = (w, r) => { const g = new THREE.CylinderGeometry(r, r, w, 28, 1); g.rotateX(Math.PI / 2); return g; };
  const rimG = (w, r) => { const g = new THREE.CylinderGeometry(r * 0.62, r * 0.62, w + 0.01, 20, 1); g.rotateX(Math.PI / 2); return g; };
  const compoundMats = [];
  // Fizik sırası: 0 FL (py=-tw/2 => dünyada sol), 1 FR, 2 RL, 3 RR. Model ekseninde sağ = +z
  const order = [[1.84, -0.8], [1.84, 0.8], [-1.56, -0.8], [-1.56, 0.8]];
  order.forEach(([x, z], k) => {
    const front = k < 2;
    const r = front ? 0.36 : 0.37, w = front ? 0.3 : 0.4;
    const pivot = new THREE.Group(); pivot.position.set(x, r, z);
    const spin = new THREE.Group(); pivot.add(spin);
    const tyre = new THREE.Mesh(tyreG(w, r), RUBBER); tyre.castShadow = true; spin.add(tyre);
    const rim = new THREE.Mesh(rimG(w, r), RIM); spin.add(rim);
    const cm = new THREE.MeshStandardMaterial({ color: 0xffd400, roughness: 0.6 });
    compoundMats.push(cm);
    for (const s of [-1, 1]) { const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.8, 0.012, 6, 32), cm); ring.position.z = s * (w / 2 + 0.002); spin.add(ring); }
    // spoke işareti (dönüşü görmek için)
    const mark = new THREE.Mesh(new THREE.BoxGeometry(r * 1.1, 0.03, w + 0.02), RIM); spin.add(mark);
    root.add(pivot);
    wheels.push({ pivot, spin, tyre, rim, baseX: x, baseZ: z, r, w });
    // süspansiyon kolları
    for (const dy of [0.08, -0.06]) {
      const from = new THREE.Vector3(x + (front ? -0.1 : 0.1), r + dy, z * 0.35), to = new THREE.Vector3(x, r + dy * 0.6, z * 0.92);
      const len = from.distanceTo(to);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, len, 6), CARBON);
      arm.position.copy(from).add(to).multiplyScalar(0.5);
      arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
      body.add(arm); detail.push(arm);
    }
  });
  root.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; } });
  const api = {
    root, body, frontWing: fw, wheels, frontFlap, rearFlap: rFlap, rainLightM, helmet, placeholder: true, detail, compoundMats,
    setCompound(c) { const col = new THREE.Color(COMPOUNDS[c].color); compoundMats.forEach(m => m.color.copy(col)); },
  };
  return api;
}

// GLB modeli yükle (Tripo çıktısı). Tekerlek düğümleri adla bulunursa döndürülür.
export async function loadGlbCar(url, team, driver) {
  let gltf = glbCache.get(url);
  if (!gltf) { gltf = await loader.loadAsync(url); glbCache.set(url, gltf); }
  const scene = gltf.scene.clone(true);
  // ölçek ve yön normalizasyonu: uzunluk ~5.6 m, +x ileri
  const box = new THREE.Box3().setFromObject(scene);
  const size = box.getSize(new THREE.Vector3());
  const long = Math.max(size.x, size.z);
  const s = 5.6 / long;
  scene.scale.setScalar(s);
  if (size.z > size.x) scene.rotation.y = Math.PI / 2;
  const box2 = new THREE.Box3().setFromObject(scene);
  scene.position.y -= box2.min.y;
  const center = box2.getCenter(new THREE.Vector3());
  scene.position.x -= center.x; scene.position.z -= center.z;
  const root = new THREE.Group(); root.add(scene);
  const wheels = [];
  const names = [/f.?l|front.?left|lf/i, /f.?r|front.?right|rf/i, /r.?l|rear.?left|lr/i, /r.?r|rear.?right|rr/i];
  scene.traverse(o => { if (o.isMesh) { o.castShadow = true; } });
  for (const re of names) {
    let found = null;
    scene.traverse(o => { if (!found && /wheel|tyre|tire/i.test(o.name) && re.test(o.name.replace(/wheel|tyre|tire/ig, ''))) found = o; });
    if (found) wheels.push({ pivot: found, spin: found, glb: true });
  }
  return { root, body: scene, wheels: wheels.length === 4 ? wheels : [], frontFlap: null, rearFlap: null, rainLightM: null, placeholder: false, detail: [], compoundMats: [], setCompound() {} };
}

export async function createCar(team, driver, manifest) {
  const entry = manifest?.assets?.find(a => a.id === `car-${team.id}`);
  if (entry && entry.status === 'ready' && entry.file) {
    try { return await loadGlbCar(entry.file, team, driver); } catch (e) { console.warn('GLB yüklenemedi, yer tutucu kullanılıyor', e); }
  }
  return createPlaceholderCar(team, driver);
}

// Fizik durumundan görsel güncelleme
export function updateCarVisual(model, car, dt, camDist = 0) {
  const r = model.root;
  r.position.set(car.x, car.y + car.heave, car.z);
  r.rotation.set(0, 0, 0);
  r.rotateY(-car.yaw);
  r.rotateZ(-car.pitch);
  r.rotateX(-car.roll);
  if (!model.placeholder && !model.wheels.length) return;
  model.wheels.forEach((w, k) => {
    if (model.placeholder) {
      w.spin.rotation.z = -car.wheelSpin[k];
      if (k < 2) w.pivot.rotation.y = -car.steerAngle;
      // yük altında süspansiyon sıkışması
      const comp = Math.min(0.03, car.load[k] / 200000);
      w.pivot.position.y = w.r + comp * 0.3;
      const off = car.pitStopWheelOff?.[k] || 0;
      w.pivot.position.z = w.baseZ + Math.sign(w.baseZ) * off;
      w.pivot.visible = off < 1.6;
    } else {
      w.spin.rotation.z = -car.wheelSpin[k];
    }
  });
  if (model.frontFlap) model.frontFlap.rotation.z = -0.29 + car.aeroBlend * 0.22;
  if (model.rearFlap) model.rearFlap.rotation.z = 0.35 - car.aeroBlend * 0.5;
  if (model.rainLightM) model.rainLightM.emissiveIntensity = car.wet > 0.15 ? (Math.floor(performance.now() / 250) % 2 ? 4 : 0.5) : 0;
  const far = camDist > 140;
  for (const d of model.detail) d.visible = !far;
}
