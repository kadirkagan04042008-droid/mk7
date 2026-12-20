// Pist görsel mesh'leri — tamamı doğrulanmış pist modelinden matematiksel olarak üretilir.
import * as THREE from 'three';
import * as TX from './textures.js';
import { validateMeshTriangles } from '../validate.js';

const UP = new THREE.Vector3(0, 1, 0);

export function buildTrackScene(track, renderer, opts = {}) {
  const group = new THREE.Group();
  group.name = 'track';
  const N = track.N, ds = track.ds;
  const quality = opts.quality || 'high';
  const report = { meshes: {} };

  const P = (i, d, yOff = 0) => {
    i = ((i % N) + N) % N;
    const rx = -track.tz[i], rz = track.tx[i];
    return [track.x[i] + rx * d, track.y[i] + d * Math.sin(track.bank[i]) + yOff, track.z[i] + rz * d];
  };

  // Genel şerit oluşturucu: dFn(i) -> [d0, d1]; mask(i) ile parçalı
  function strip(dFn, { mask = null, yOff = 0, vScale = 10, lat = 1, uWidth = null, colorFn = null } = {}) {
    const pos = [], uv = [], idx = [], col = [];
    let segStart = -1;
    const emit = (i, sAcc) => {
      const [d0, d1] = dFn(i);
      for (let k = 0; k <= lat; k++) {
        const d = d0 + (d1 - d0) * (k / lat);
        const p = P(i, d, typeof yOff === 'function' ? yOff(i, k / lat) : yOff);
        pos.push(p[0], p[1], p[2]);
        uv.push(uWidth ? (d - d0) / uWidth : k / lat, sAcc / vScale);
        if (colorFn) { const c = colorFn(i, k / lat); col.push(c[0], c[1], c[2]); }
      }
    };
    const rows = [];
    let start = 0;
    if (mask) { start = 0; while (start < N && mask(start)) start++; if (start === N) start = 0; }
    let prevRow = -1;
    for (let c = 0; c <= N; c++) {
      const i = (start + c) % N;
      const on = !mask || mask(i);
      if (on) {
        const row = pos.length / 3 / (lat + 1);
        emit(i, (start + c) * ds);
        if (prevRow >= 0) {
          for (let k = 0; k < lat; k++) {
            const a = prevRow * (lat + 1) + k, b = row * (lat + 1) + k;
            idx.push(a, a + 1, b, a + 1, b + 1, b);
          }
        }
        prevRow = row;
      } else prevRow = -1;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    if (colorFn) g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  // ---- Malzemeler ----
  const asphaltTex = TX.asphaltTexture(renderer);
  asphaltTex.repeat.set(1, 1);
  const wetness = opts.wet || 0;
  const asphaltMat = new THREE.MeshStandardMaterial({ map: asphaltTex, roughness: 0.92 - wetness * 0.75, metalness: 0.0, color: new THREE.Color().setScalar(1 - wetness * 0.35) });
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6 });
  const kerbMat = new THREE.MeshStandardMaterial({ map: TX.kerbTexture(), roughness: 0.55 });
  const grassTex = TX.grassTexture(renderer); grassTex.repeat.set(1, 1);
  const runoffMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  const gravelTex = TX.gravelTexture();
  const gravelMat = new THREE.MeshStandardMaterial({ map: gravelTex, roughness: 1 });
  const grassMat = new THREE.MeshStandardMaterial({ map: grassTex, roughness: 1 });

  // ---- Yol yüzeyi ----
  const road = strip(i => [-track.halfW[i], track.halfW[i]], { lat: 4, vScale: 12, yOff: 0.02 });
  const tri = validateMeshTriangles(road.attributes.position.array, road.index.array);
  report.meshes.road = tri;
  const roadMesh = new THREE.Mesh(road, asphaltMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);
  // Beyaz kenar çizgileri
  for (const side of [-1, 1]) {
    const g = strip(i => side < 0 ? [-track.halfW[i], -track.halfW[i] + 0.22] : [track.halfW[i] - 0.22, track.halfW[i]], { yOff: 0.035 });
    const m = new THREE.Mesh(g, lineMat); m.receiveShadow = true; group.add(m);
  }
  // Pit yolu asfaltı (pit ofseti olan yerlerde)
  {
    const side = track.pitSide;
    const g = strip(i => {
      const o = track.pitOffset[i];
      const a = side * (o - track.pitWidth / 2), b = side * (o + track.pitWidth / 2);
      return side > 0 ? [Math.max(a, track.halfW[i] - 0.05), b] : [a, Math.min(b, -track.halfW[i] + 0.05)];
    }, { mask: i => track.pitOffset[i] > track.halfW[i] - track.pitWidth / 2 + 0.3, yOff: 0.018, vScale: 12 });
    const m = new THREE.Mesh(g, asphaltMat); m.receiveShadow = true; group.add(m);
    // pit yolu hız sınırı çizgisi ve pit duvarı
    const wallMask = i => track.pitOffset[i] > track.halfW[i] + 2.5;
    const wallD = i => side * (track.halfW[i] + 1.2);
    const wall = strip(i => [wallD(i) - 0.25 * side, wallD(i) + 0.25 * side], { mask: wallMask, yOff: (i, t) => 1.0 });
    const wallSide = buildWall(track, wallD, wallMask, 1.0, new THREE.MeshStandardMaterial({ color: 0xbfc3c8, roughness: 0.7 }));
    group.add(wallSide);
    group.add(new THREE.Mesh(wall, new THREE.MeshStandardMaterial({ color: 0x9aa0a6 })));
  }
  // Kerbler
  for (const side of [-1, 1]) {
    const g = strip(i => side < 0 ? [-track.halfW[i] - track.kerbW, -track.halfW[i]] : [track.halfW[i], track.halfW[i] + track.kerbW],
      { mask: i => track.kerb[i] === 1 && !(track.pitOffset[i] > track.halfW[i] && Math.sign(track.pitSide) === side), yOff: (i, t) => 0.03 + (side < 0 ? (1 - t) : t) * 0.0 + 0.02 * (side < 0 ? t : 1 - t), vScale: 4 });
    const m = new THREE.Mesh(g, kerbMat); m.receiveShadow = true; group.add(m);
  }
  // Kaçış alanları (çim/çakıl/asfalt) — yüzey türüne göre renk
  const surfColor = (i, d) => {
    const s = track.surfaceAt(i, d);
    if (s === 'gravel') return [0.72, 0.64, 0.49];
    if (s === 'grass') return [0.24, 0.42, 0.17];
    if (s === 'pit' || s === 'asphalt') return [0.24, 0.25, 0.26];
    return track.street ? [0.33, 0.34, 0.35] : [0.36, 0.37, 0.38];
  };
  for (const side of [-1, 1]) {
    const inner = i => track.halfW[i] + (track.kerb[i] ? track.kerbW : 0);
    const outer = i => (side < 0 ? track.edgeL[i] : track.edgeR[i]);
    const g = strip(i => side < 0 ? [-outer(i), -inner(i)] : [inner(i), outer(i)], {
      lat: 6, yOff: 0.0, uWidth: 8, vScale: 8,
      mask: i => !(track.pitOffset[i] > track.halfW[i] + 1 && Math.sign(track.pitSide) === side),
      colorFn: (i, t) => { const d = side < 0 ? -outer(i) + (outer(i) - inner(i)) * t : inner(i) + (outer(i) - inner(i)) * t; return surfColor(i, d * 0.999); },
    });
    const m = new THREE.Mesh(g, runoffMat); m.receiveShadow = true; group.add(m);
  }
  // ---- Bariyerler ----
  const barMat = new THREE.MeshStandardMaterial({ map: TX.barrierTexture(track.street), roughness: 0.7 });
  const barH = track.street ? 1.25 : 1.0;
  for (const side of [-1, 1]) {
    const dFn = i => side * (side < 0 ? track.edgeL[i] : track.edgeR[i]);
    group.add(buildWall(track, dFn, null, barH, barMat, side));
  }
  // Sokak pistlerinde tel çit
  if (track.street && quality !== 'low') {
    const fenceMat = new THREE.MeshStandardMaterial({ color: 0x888888, transparent: true, opacity: 0.25, side: THREE.DoubleSide, depthWrite: false });
    for (const side of [-1, 1]) {
      const dFn = i => side * ((side < 0 ? track.edgeL[i] : track.edgeR[i]) + 0.15);
      const f = buildWall(track, dFn, null, 3.6, fenceMat, side, barH);
      group.add(f);
    }
  }
  // ---- Başlangıç/bitiş, grid ----
  {
    const cm = new THREE.MeshStandardMaterial({ map: TX.checkerTexture(), roughness: 0.6 });
    const i0 = 0;
    const g = strip(i => [-track.halfW[i], track.halfW[i]], { mask: i => i === 0 || i === 1, yOff: 0.04, vScale: 2 });
    const tex = cm.map; tex.repeat.set(8, 1);
    group.add(new THREE.Mesh(g, cm));
    // grid kutuları
    const gm = new THREE.MeshBasicMaterial({ color: 0xffffff });
    for (const slot of track.grid) {
      const f = track.frameAt(slot.s, slot.d);
      const box = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 0.18), gm);
      box.position.set(f.x + f.tx * 0.8, f.y + 0.045, f.z + f.tz * 0.8);
      box.rotation.x = -Math.PI / 2; box.rotation.z = -Math.atan2(f.tz, f.tx) + Math.PI / 2;
      group.add(box);
    }
  }
  // Başlangıç ışıkları (gantry)
  const lights = buildStartGantry(track);
  group.add(lights.group);
  // ---- Arazi ----
  const terrain = buildTerrain(track, grassMat, quality);
  group.add(terrain);
  // ---- Tribünler, garajlar, ağaçlar, tabelalar ----
  group.add(buildGrandstands(track, quality));
  group.add(buildPitBuildings(track, opts.teams || []));
  if (quality !== 'low') group.add(buildTrees(track, quality));
  group.add(buildBrakeBoards(track));
  group.add(buildTunnelsAndBridges(track));
  if (opts.night) group.add(buildLightPoles(track));
  return { group, startLights: lights, report, materials: { asphaltMat } };
}

function buildWall(track, dFn, mask, height, mat, side = 1, baseY = 0) {
  const N = track.N, ds = track.ds;
  const pos = [], uv = [], idx = [];
  let prev = -1;
  let start = 0;
  if (mask) { while (start < N && mask(start)) start++; if (start === N) start = 0; }
  for (let c = 0; c <= N; c++) {
    const i = (start + c) % N;
    if (mask && !mask(i)) { prev = -1; continue; }
    const d = dFn(i);
    const rx = -track.tz[i], rz = track.tx[i];
    const x = track.x[i] + rx * d, z = track.z[i] + rz * d, y = track.y[i] + d * Math.sin(track.bank[i]) - 0.3 + baseY;
    const v = pos.length / 3;
    pos.push(x, y, z, x, y + height + 0.3, z);
    uv.push((start + c) * ds / 8, 0, (start + c) * ds / 8, 1);
    if (prev >= 0) {
      if (side > 0) idx.push(prev, v, prev + 1, prev + 1, v, v + 1);
      else idx.push(prev, prev + 1, v, prev + 1, v + 1, v);
    }
    prev = v;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.castShadow = false; m.receiveShadow = true;
  if (mat.transparent) m.renderOrder = 2;
  if (!mat.transparent) mat.side = THREE.DoubleSide;
  return m;
}

function buildTerrain(track, mat, quality) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < track.N; i++) { minX = Math.min(minX, track.x[i]); maxX = Math.max(maxX, track.x[i]); minZ = Math.min(minZ, track.z[i]); maxZ = Math.max(maxZ, track.z[i]); }
  const M = 600;
  minX -= M; maxX += M; minZ -= M; maxZ += M;
  const cell = quality === 'low' ? 24 : 14;
  const nx = Math.ceil((maxX - minX) / cell) + 1, nz = Math.ceil((maxZ - minZ) / cell) + 1;
  const pos = new Float32Array(nx * nz * 3), uv = new Float32Array(nx * nz * 2);
  let avgY = 0; for (let i = 0; i < track.N; i++) avgY += track.y[i]; avgY /= track.N;
  for (let a = 0; a < nx; a++) for (let b = 0; b < nz; b++) {
    const x = minX + a * cell, z = minZ + b * cell;
    let wsum = 0, ysum = 0, near = Infinity, nearY = 0, minNear = Infinity;
    track.hash.query(x, z, 160, i => {
      const d2 = (track.x[i] - x) ** 2 + (track.z[i] - z) ** 2;
      const w = 1 / (d2 + 400);
      wsum += w; ysum += w * track.y[i];
      if (d2 < near) { near = d2; nearY = track.y[i]; }
      const reach = Math.max(track.edgeL[i], track.edgeR[i], track.pitOffset[i] + track.pitWidth) + 6;
      if (d2 < reach * reach) minNear = Math.min(minNear, track.y[i] - Math.abs(Math.sin(track.bank[i])) * reach);
    });
    let y = wsum > 0 ? ysum / wsum : avgY;
    const dist = Math.sqrt(near);
    if (Number.isFinite(minNear)) y = Math.min(y, minNear) - 0.35;
    else if (dist < 60) y = Math.min(y, nearY) - 0.35 - (dist - 20) * 0.0;
    const k = a * nz + b;
    pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z;
    uv[k * 2] = x / 20; uv[k * 2 + 1] = z / 20;
  }
  const idx = [];
  for (let a = 0; a < nx - 1; a++) for (let b = 0; b < nz - 1; b++) {
    const k = a * nz + b;
    idx.push(k, k + 1, k + nz, k + 1, k + nz + 1, k + nz);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  m.receiveShadow = true;
  m.name = 'terrain';
  return m;
}

function buildStartGantry(track) {
  const group = new THREE.Group();
  const f = track.frameAt(6, 0);
  const hw = track.halfW[0] + 2;
  const mat = new THREE.MeshStandardMaterial({ color: 0x222428, metalness: 0.6, roughness: 0.4 });
  const beam = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.8, hw * 2 + 1), mat);
  beam.position.set(0, 7.5, 0);
  group.add(beam);
  for (const s of [-1, 1]) { const pole = new THREE.Mesh(new THREE.BoxGeometry(0.5, 8, 0.5), mat); pole.position.set(0, 4, s * (hw + 0.4)); group.add(pole); }
  const pods = [];
  for (let k = 0; k < 5; k++) {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.6, 0.7), mat);
    housing.position.set(-0.4, 6.4, (k - 2) * 0.9);
    group.add(housing);
    const lamps = [];
    for (let j = 0; j < 2; j++) {
      const lm = new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0x000000, emissiveIntensity: 3 });
      const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.2, 16), lm);
      lamp.position.set(-0.66, 6.8 - j * 0.6, (k - 2) * 0.9);
      lamp.rotation.y = -Math.PI / 2;
      group.add(lamp); lamps.push(lm);
    }
    pods.push(lamps);
  }
  group.position.set(f.x, f.y, f.z);
  group.rotation.y = -Math.atan2(f.tz, f.tx);
  return {
    group,
    set(n) { pods.forEach((ls, k) => ls.forEach(m => { const on = k < n; m.emissive.setHex(on ? 0xff1010 : 0x000000); m.color.setHex(on ? 0xff2020 : 0x220000); })); },
  };
}

function buildGrandstands(track, quality) {
  const group = new THREE.Group();
  const crowd = new THREE.MeshStandardMaterial({ map: TX.crowdTexture(), roughness: 0.9 });
  const frame = new THREE.MeshStandardMaterial({ color: 0xd0d4d8, roughness: 0.6 });
  const roof = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4, metalness: 0.2 });
  // basamaklı tribün kesiti
  const shape = new THREE.Shape();
  shape.moveTo(0, 0); shape.lineTo(14, 0); shape.lineTo(14, 1);
  for (let k = 0; k < 7; k++) { const x = 14 - k * 2; shape.lineTo(x, 1 + k * 1.4); shape.lineTo(x - 2, 1 + k * 1.4); }
  shape.lineTo(0, 11); shape.lineTo(0, 0);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 36, bevelEnabled: false });
  geo.translate(0, 0, -18);
  const spots = [];
  const side = -track.pitSide;
  for (let s = -300; s <= 260; s += 40) spots.push({ s: track.wrapS(s), side });
  // virajlar: yüksek eğriliğin dış tarafı
  const N = track.N;
  let last = -1e9;
  for (let i = 0; i < N; i += 5) {
    const k = track.kappa[i];
    if (Math.abs(k) > 1 / 60 && i * track.ds - last > 500) { last = i * track.ds; spots.push({ s: i * track.ds, side: k > 0 ? 1 : -1 }); }
  }
  for (const sp of spots) {
    const i = track.idx(sp.s);
    const edge = sp.side < 0 ? track.edgeL[i] : track.edgeR[i];
    // başka bir pist kesimine çakışmayacak yer
    const off = edge + 4;
    const f = track.frameAt(sp.s, sp.side * off);
    let clear = true;
    track.hash.query(f.x, f.z, 40, j => { const D = Math.hypot(track.x[j] - f.x, track.z[j] - f.z); if (D < Math.max(track.edgeL[j], track.edgeR[j]) + 16 && Math.abs(j - i) > 30) clear = false; });
    if (!clear) continue;
    const m = new THREE.Mesh(geo, [frame, crowd]);
    // yüz gruplarını ayarla: ön yüz (basamaklar) kalabalık dokusu
    m.position.set(f.x, f.y - 0.3, f.z);
    const yaw = Math.atan2(f.tz, f.tx);
    m.rotation.y = -yaw + (sp.side > 0 ? -Math.PI / 2 : Math.PI / 2);
    m.castShadow = quality === 'high'; m.receiveShadow = true;
    group.add(m);
    const r = new THREE.Mesh(new THREE.BoxGeometry(16, 0.3, 37), roof);
    r.position.set(7, 14, 0);
    const rr = new THREE.Group(); rr.add(r); rr.position.copy(m.position); rr.rotation.copy(m.rotation);
    group.add(rr);
  }
  // kalabalık dokusunu basamaklara uygula
  geo.clearGroups(); geo.addGroup(0, geo.index ? geo.index.count : geo.attributes.position.count, 1);
  return group;
}

function buildPitBuildings(track, teams) {
  const group = new THREE.Group();
  const side = track.pitSide;
  const bmat = new THREE.MeshStandardMaterial({ color: 0xe6e8eb, roughness: 0.6 });
  const glass = new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.1, metalness: 0.6 });
  track.pit.boxes.forEach((b, k) => {
    const team = teams[k];
    const f = track.frameAt(b.s, b.d + side * 9);
    const yaw = Math.atan2(f.tz, f.tx);
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(14.6, 9, 12), bmat);
    body.position.y = 4.5; g.add(body);
    const up = new THREE.Mesh(new THREE.BoxGeometry(14.6, 3, 12.4), glass); up.position.y = 7.5; g.add(up);
    if (team) {
      const door = new THREE.Mesh(new THREE.PlaneGeometry(12, 5), new THREE.MeshStandardMaterial({ color: team.colors.primary, roughness: 0.5 }));
      door.position.set(0, 2.5, -side * 6.01); door.rotation.y = side > 0 ? Math.PI : 0; g.add(door);
      const label = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.6), new THREE.MeshBasicMaterial({ map: TX.textSprite(team.name.toUpperCase(), '#fff', team.colors.primary === '#ffffff' ? '#1634cb' : team.colors.primary, 512, 80) }));
      label.position.set(0, 5.9, -side * 6.05); label.rotation.y = side > 0 ? Math.PI : 0; g.add(label);
    }
    g.position.set(f.x, f.y - 0.1, f.z);
    g.rotation.y = -yaw;
    group.add(g);
  });
  return group;
}

function buildTrees(track, quality) {
  const count = quality === 'high' ? 1800 : 700;
  const trunkG = new THREE.CylinderGeometry(0.25, 0.35, 3, 6); trunkG.translate(0, 1.5, 0);
  const leafG = new THREE.ConeGeometry(2.6, 7, 8); leafG.translate(0, 6, 0);
  const trunkM = new THREE.MeshStandardMaterial({ color: 0x5a3d26, roughness: 1 });
  const leafM = new THREE.MeshStandardMaterial({ color: 0x2f5a2a, roughness: 0.95 });
  const trunks = new THREE.InstancedMesh(trunkG, trunkM, count);
  const leaves = new THREE.InstancedMesh(leafG, leafM, count);
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < track.N; i++) { minX = Math.min(minX, track.x[i]); maxX = Math.max(maxX, track.x[i]); minZ = Math.min(minZ, track.z[i]); maxZ = Math.max(maxZ, track.z[i]); }
  const M = 350;
  let seed = 9; const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  let n = 0, tries = 0;
  while (n < count && tries < count * 20) {
    tries++;
    const x = minX - M + r() * (maxX - minX + 2 * M), z = minZ - M + r() * (maxZ - minZ + 2 * M);
    let ok = true, nearY = null, nd = Infinity;
    track.hash.query(x, z, 70, i => {
      const d = Math.hypot(track.x[i] - x, track.z[i] - z);
      const reach = Math.max(track.edgeL[i], track.edgeR[i], track.pitOffset[i] + 20) + 10;
      if (d < reach) ok = false;
      if (d < nd) { nd = d; nearY = track.y[i]; }
    });
    if (!ok) continue;
    if (track.street && r() < 0.6) continue;
    let y = nearY != null ? nearY - 0.4 : 0;
    if (nearY == null) { let best = Infinity; for (let i = 0; i < track.N; i += 20) { const d = (track.x[i] - x) ** 2 + (track.z[i] - z) ** 2; if (d < best) { best = d; y = track.y[i] - 0.5; } } }
    const s = 0.7 + r() * 0.8;
    p.set(x, y, z); q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6.28); sc.set(s, s * (0.8 + r() * 0.5), s);
    m4.compose(p, q, sc);
    trunks.setMatrixAt(n, m4); leaves.setMatrixAt(n, m4);
    n++;
  }
  trunks.count = n; leaves.count = n;
  const g = new THREE.Group(); g.add(trunks); g.add(leaves);
  return g;
}

function buildBrakeBoards(track) {
  const group = new THREE.Group();
  const cache = {};
  for (const b of track.brakeBoards) {
    const i = track.idx(b.s);
    const side = track.kappa[track.idx(b.s + 160)] > 0 ? 1 : -1; // virajın dış tarafı
    const off = Math.min((side < 0 ? track.edgeL[i] : track.edgeR[i]) - 0.6, track.halfW[i] + 6);
    const f = track.frameAt(b.s, side * off);
    const tex = cache[b.label] || (cache[b.label] = TX.textSprite(b.label, '#111', '#fff', 128, 128));
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide }));
    m.position.set(f.x, f.y + 1.6, f.z);
    m.rotation.y = -Math.atan2(f.tz, f.tx) - Math.PI / 2;
    group.add(m);
  }
  return group;
}

function buildTunnelsAndBridges(track) {
  const group = new THREE.Group();
  const N = track.N, ds = track.ds;
  const mat = new THREE.MeshStandardMaterial({ color: 0x8d9095, roughness: 0.85, side: THREE.DoubleSide });
  const lampM = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff1c2, emissiveIntensity: 2 });
  for (const [a, b] of track.def.tunnels || []) {
    const i0 = Math.floor(a * N), i1 = Math.floor(b * N);
    const pos = [], idx = [];
    for (let i = i0; i <= i1; i++) {
      const ii = i % N;
      const rx = -track.tz[ii], rz = track.tx[ii];
      const wl = track.edgeL[ii] + 0.5, wr = track.edgeR[ii] + 0.5, y = track.y[ii];
      const pts = [[-wl, -0.3], [-wl, 7], [wr, 7], [wr, -0.3]];
      const v = pos.length / 3;
      for (const [d, h] of pts) pos.push(track.x[ii] + rx * d, y + h, track.z[ii] + rz * d);
      if (i > i0) { for (let k = 0; k < 3; k++) { const p0 = v - 4 + k, p1 = v + k; idx.push(p0, p1, p0 + 1, p0 + 1, p1, p1 + 1); } }
      if ((i - i0) % 6 === 0) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.1, 0.3), lampM);
        lamp.position.set(track.x[ii], y + 6.9, track.z[ii]);
        lamp.rotation.y = -Math.atan2(track.tz[ii], track.tx[ii]);
        group.add(lamp);
      }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    group.add(new THREE.Mesh(g, mat));
  }
  // köprü ayakları
  const pillarM = new THREE.MeshStandardMaterial({ color: 0xa7abb0, roughness: 0.8 });
  for (const c of track.crossings) {
    for (let k = -20; k <= 20; k += 5) {
      const i = (c.upper + k + N) % N;
      if (Math.abs(k) < 5) continue; // alt yolun üstünde ayak yok
      const lowY = track.y[c.lower] - 0.5;
      const h = track.y[i] - lowY;
      if (h < 2) continue;
      for (const side of [-1, 1]) {
        const d = side * (track.halfW[i] + 0.4);
        const f = track.frameAt(i * ds, d);
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.8, h, 0.8), pillarM);
        p.position.set(f.x, lowY + h / 2, f.z);
        group.add(p);
      }
    }
    // köprü tabliyesi (alt yüz)
    const pos = [], idx = [];
    for (let k = -40; k <= 40; k++) {
      const i = (c.upper + k + N) % N;
      const rx = -track.tz[i], rz = track.tx[i];
      const v = pos.length / 3;
      for (const d of [-track.edgeL[i], track.edgeR[i]]) pos.push(track.x[i] + rx * d, track.y[i] - 0.6, track.z[i] + rz * d);
      if (k > -40) idx.push(v - 2, v, v - 1, v - 1, v, v + 1);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
    group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x6d7075, side: THREE.DoubleSide })));
  }
  return group;
}

function buildLightPoles(track) {
  const group = new THREE.Group();
  const N = track.N;
  const poleG = new THREE.CylinderGeometry(0.15, 0.2, 14, 6); poleG.translate(0, 7, 0);
  const headG = new THREE.BoxGeometry(1.6, 0.6, 0.6); headG.translate(0, 14, 0);
  const poleM = new THREE.MeshStandardMaterial({ color: 0x666a70 });
  const headM = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d6, emissiveIntensity: 3 });
  const step = Math.round(55 / track.ds);
  const cnt = Math.ceil(N / step) * 2;
  const poles = new THREE.InstancedMesh(poleG, poleM, cnt), heads = new THREE.InstancedMesh(headG, headM, cnt);
  const m4 = new THREE.Matrix4(); let n = 0;
  for (let i = 0; i < N; i += step) for (const side of [-1, 1]) {
    const d = side * ((side < 0 ? track.edgeL[i] : track.edgeR[i]) + 1.5);
    const f = track.frameAt(i * track.ds, d);
    m4.makeTranslation(f.x, f.y - 0.3, f.z);
    poles.setMatrixAt(n, m4); heads.setMatrixAt(n, m4); n++;
  }
  poles.count = heads.count = n;
  group.add(poles); group.add(heads);
  return group;
}
