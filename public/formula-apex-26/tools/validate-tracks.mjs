// Kullanım: node tools/validate-tracks.mjs [pistId ...]
// Her pist için geometri denetimi + 10 otomatik test turu çalıştırır, raporu data/validation-report.json'a yazar.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Track } from '../js/track.js';
import { validateTrack } from '../js/validate.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'data/circuits');
const want = process.argv.slice(2);
const files = fs.readdirSync(dir).filter(f => f.endsWith('.json') && (!want.length || want.includes(f.replace('.json', ''))));
const report = [];
let failed = 0;
for (const f of files) {
  const t0 = Date.now();
  const track = new Track(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  const r = validateTrack(track);
  r.ms = Date.now() - t0;
  report.push(r);
  if (!r.passed) failed++;
  const fmt = s => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, '0')}`;
  const best = r.lapTimes.length ? Math.min(...r.lapTimes.slice(1)) : NaN;
  console.log(`${r.passed ? 'GEÇTİ ' : 'KALDI '} ${r.id.padEnd(11)} tur=${r.lapTimes.length} en iyi=${Number.isFinite(best) ? fmt(best) : '-'} hata=${r.errors} uyarı=${r.warnings} ${r.ms}ms`);
  const counts = {};
  for (const i of r.issues) { counts[i.code] = (counts[i.code] || 0) + 1; }
  if (r.issues.length) console.log('       ', JSON.stringify(counts), '|', r.issues.slice(0, 4).map(i => i.msg).join(' | '));
}
if (!want.length) fs.writeFileSync(path.join(root, 'data/validation-report.json'), JSON.stringify({ generated: new Date().toISOString(), report }, null, 1));
console.log(failed ? `${failed} pist başarısız` : 'Tüm pistler doğrulamayı geçti');
process.exit(failed ? 1 : 0);
