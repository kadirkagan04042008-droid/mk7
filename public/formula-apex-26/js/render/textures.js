// Prosedürel dokular (canvas) — harici görsel varlık gerektirmez
import * as THREE from 'three';

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function rnd(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; }

export function asphaltTexture(renderer) {
  const c = canvas(512, 512), g = c.getContext('2d');
  const r = rnd(7);
  g.fillStyle = '#3b3d40'; g.fillRect(0, 0, 512, 512);
  const img = g.getImageData(0, 0, 512, 512);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * 38 + (r() < 0.02 ? 30 : 0);
    img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n + 1;
  }
  g.putImageData(img, 0, 0);
  // lastik izleri (yarış çizgisi tonu)
  g.globalAlpha = 0.08; g.fillStyle = '#000';
  for (let k = 0; k < 40; k++) g.fillRect(180 + r() * 150, r() * 512, 4 + r() * 6, 40 + r() * 120);
  g.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

export function kerbTexture() {
  const c = canvas(64, 128), g = c.getContext('2d');
  g.fillStyle = '#d81e1e'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#f4f4f4'; g.fillRect(0, 64, 64, 64);
  g.fillStyle = 'rgba(0,0,0,0.15)'; for (let y = 0; y < 128; y += 8) g.fillRect(0, y, 64, 2);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function grassTexture(renderer) {
  const c = canvas(256, 256), g = c.getContext('2d');
  const r = rnd(3);
  g.fillStyle = '#3d6b2c'; g.fillRect(0, 0, 256, 256);
  for (let k = 0; k < 9000; k++) { const v = r(); g.fillStyle = `rgba(${40 + v * 50},${80 + v * 60},${30 + v * 20},0.5)`; g.fillRect(r() * 256, r() * 256, 1, 2 + r() * 3); }
  // biçme şeritleri
  g.globalAlpha = 0.08; g.fillStyle = '#fff'; g.fillRect(0, 0, 256, 128); g.globalAlpha = 1;
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

export function gravelTexture() {
  const c = canvas(256, 256), g = c.getContext('2d');
  const r = rnd(11);
  g.fillStyle = '#b9a47e'; g.fillRect(0, 0, 256, 256);
  for (let k = 0; k < 6000; k++) { const v = r(); g.fillStyle = `rgba(${150 + v * 80},${130 + v * 70},${100 + v * 50},0.8)`; g.beginPath(); g.arc(r() * 256, r() * 256, 0.6 + r() * 1.6, 0, 6.3); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function barrierTexture(street) {
  const c = canvas(512, 64), g = c.getContext('2d');
  if (street) {
    g.fillStyle = '#d9d9d9'; g.fillRect(0, 0, 512, 64);
    g.fillStyle = '#1b1f3a'; g.fillRect(0, 10, 512, 40);
    g.fillStyle = '#ffffff'; g.font = 'bold 26px sans-serif'; g.textBaseline = 'middle';
    for (let x = 10; x < 512; x += 256) g.fillText('FORMULA APEX 26', x, 31);
  } else {
    // TecPro tarzı bloklar
    const cols = ['#1d4fa0', '#e8e8e8', '#c62828', '#e8e8e8'];
    for (let k = 0; k < 8; k++) { g.fillStyle = cols[k % 4]; g.fillRect(k * 64, 0, 62, 64); }
    g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(0, 56, 512, 8);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function checkerTexture() {
  const c = canvas(64, 16), g = c.getContext('2d');
  for (let x = 0; x < 16; x++) for (let y = 0; y < 4; y++) { g.fillStyle = (x + y) % 2 ? '#111' : '#f5f5f5'; g.fillRect(x * 4, y * 4, 4, 4); }
  const t = new THREE.CanvasTexture(c); t.magFilter = THREE.NearestFilter; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping;
  return t;
}

export function crowdTexture() {
  const c = canvas(256, 128), g = c.getContext('2d');
  const r = rnd(5);
  g.fillStyle = '#555'; g.fillRect(0, 0, 256, 128);
  const cols = ['#e53935', '#fdd835', '#1e88e5', '#ffffff', '#43a047', '#fb8c00', '#8e24aa', '#212121'];
  for (let y = 4; y < 128; y += 8) for (let x = 2; x < 256; x += 5) { g.fillStyle = cols[Math.floor(r() * cols.length)]; g.fillRect(x + r() * 2, y + r() * 2, 3, 5); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function textSprite(text, color = '#fff', bg = 'rgba(0,0,0,0.6)', w = 256, h = 64) {
  const c = canvas(w, h), g = c.getContext('2d');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  g.fillStyle = color; g.font = `bold ${Math.floor(h * 0.6)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, w / 2, h / 2);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
