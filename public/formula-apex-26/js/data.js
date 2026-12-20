// Veri yükleme ve kayıt (localStorage)
const cache = new Map();
async function getJSON(url) {
  if (cache.has(url)) return cache.get(url);
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${url} yüklenemedi (${r.status})`);
  const j = await r.json();
  cache.set(url, j);
  return j;
}

export async function loadBaseData() {
  const [teams, drivers, calendar, manifest] = await Promise.all([
    getJSON('data/teams.json'), getJSON('data/drivers.json'), getJSON('data/calendar.json'),
    getJSON('assets/manifest.json').catch(() => ({ assets: [] })),
  ]);
  const teamMap = {};
  for (const t of teams.teams) teamMap[t.id] = t;
  return { teams: teamMap, teamList: teams.teams, drivers: drivers.drivers, calendar, manifest };
}

export function loadCircuit(id) { return getJSON(`data/circuits/${id}.json`); }
export function loadValidationReport() { return getJSON('data/validation-report.json').catch(() => null); }

// ---- Ayarlar ----
const SETTINGS_KEY = 'fa26.settings.v1';
export const DEFAULT_SETTINGS = {
  mode: 'sim', difficulty: 85,
  assists: { abs: true, tc: true, steer: true, autoGear: true, racingLine: true, autoAero: true },
  quality: 'auto', fov: 62, camShake: 0.5, camHeight: 1, camDist: 1, headMove: 1, camMode: 'chase',
  volumes: { master: 0.8, engine: 0.8, effects: 0.7, radio: 0.9 }, voice: true, subtitles: true,
  tilt: false, sensitivity: 1, damage: true, safetyCar: true, playerDriverId: 'hamilton',
  motionBlur: false, mirrors: true,
};
export function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return deepMerge(structuredClone(DEFAULT_SETTINGS), s);
  } catch { return structuredClone(DEFAULT_SETTINGS); }
}
export function saveSettings(s) { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* dolu */ } }
function deepMerge(a, b) {
  for (const k of Object.keys(b || {})) {
    if (b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) && a[k] && typeof a[k] === 'object') deepMerge(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}

// ---- Şampiyona kaydı ----
const CHAMP_KEY = 'fa26.championship.v1';
export function loadChampionship() { try { return JSON.parse(localStorage.getItem(CHAMP_KEY) || 'null'); } catch { return null; } }
export function saveChampionship(c) { try { localStorage.setItem(CHAMP_KEY, JSON.stringify(c)); } catch { /* dolu */ } }
export function clearChampionship() { localStorage.removeItem(CHAMP_KEY); }

// ---- Zaman denemesi rekorları ----
const TT_KEY = 'fa26.timetrial.v1';
export function loadRecords() { try { return JSON.parse(localStorage.getItem(TT_KEY) || '{}'); } catch { return {}; } }
export function saveRecord(circuit, time, driverId) {
  const r = loadRecords();
  if (!r[circuit] || time < r[circuit].time) { r[circuit] = { time, driverId, date: new Date().toISOString().slice(0, 10) }; try { localStorage.setItem(TT_KEY, JSON.stringify(r)); } catch { /* */ } return true; }
  return false;
}
