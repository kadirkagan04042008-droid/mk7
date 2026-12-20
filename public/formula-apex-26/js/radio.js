// Yarış mühendisi: oyuncunun sorularına canlı telemetriye dayalı Türkçe yanıtlar
import { COMPOUNDS } from './physics.js';

const n1 = (x) => x.toFixed(1).replace('.', ',');

export const RADIO_QUESTIONS = [
  { id: 'weather', label: 'Hava durumu' },
  { id: 'tyres', label: 'Lastik durumu' },
  { id: 'damage', label: 'Araç hasarı' },
  { id: 'ahead', label: 'Öndeki fark' },
  { id: 'behind', label: 'Arkadaki fark' },
  { id: 'strategy', label: 'Pit stratejisi' },
  { id: 'teammate', label: 'Takım arkadaşı' },
  { id: 'championship', label: 'Şampiyona durumu' },
];

export function engineerAnswer(q, session, e, champ) {
  const car = e.car;
  switch (q) {
    case 'weather': {
      const w = session.weather;
      const now = w.rainNow > 0.5 ? 'şiddetli yağmur var' : w.rainNow > 0.1 ? 'hafif yağmur var' : w.clouds > 0.5 ? 'hava bulutlu, yağış yok' : 'hava açık';
      let fut = '';
      if (w.r1 > w.rainNow + 0.15 && session.isRace) fut = ' Radarda yağmur görünüyor, yarışın ilerleyen bölümünde bekliyoruz.';
      else if (w.r1 < w.rainNow - 0.15) fut = ' Yağmur azalacak, pist kurumaya başlayacak.';
      return `Şu an ${now}. Pist sıcaklığı ${Math.round(session.trackTemp ?? 30)} derece, ıslaklık yüzde ${Math.round(session.wet * 100)}.${fut}`;
    }
    case 'tyres': {
      const c = COMPOUNDS[car.compound];
      const wear = car.tyreWear.map(w => Math.round(w * 100));
      const tAvg = car.tyreTemp.reduce((a, b) => a + b, 0) / 4;
      const tState = tAvg < c.tMin ? 'soğuk, ısıtmaya çalış' : tAvg > c.tMax ? 'aşırı ısınmış, biraz koru' : 'çalışma penceresinde';
      return `${c.name} lastikler ${car.tyreLaps} turluk. Aşınma: ön sol ${wear[0]}, ön sağ ${wear[1]}, arka sol ${wear[2]}, arka sağ ${wear[3]} yüzde. Sıcaklıklar ${tState}.`;
    }
    case 'damage': {
      const d = car.damage, parts = [];
      if (d.frontWing > 0.1) parts.push(`ön kanat yüzde ${Math.round(d.frontWing * 100)}`);
      if (d.rearWing > 0.1) parts.push(`arka kanat yüzde ${Math.round(d.rearWing * 100)}`);
      if (d.floor > 0.1) parts.push(`zemin yüzde ${Math.round(d.floor * 100)}`);
      if (d.suspL > 0.1 || d.suspR > 0.1) parts.push('süspansiyonda hasar');
      if (d.puncture.some(x => x)) parts.push('lastik patlağı');
      return parts.length ? `Hasar raporu: ${parts.join(', ')}.${d.frontWing > 0.35 ? ' Ön kanat değişimi önerilir.' : ''}` : 'Araçta önemli bir hasar görmüyoruz, her şey yolunda.';
    }
    case 'ahead':
      if (e.position === 1) return 'Lidersin! Arkadaki farka odaklan.';
      return e.gapAhead != null ? `Öndeki araçla farkımız ${n1(e.gapAhead)} saniye. Önündeki ${e.ahead?.driver.name ?? ''}.` : 'Öndeki farkı şu an ölçemiyoruz.';
    case 'behind': {
      const behind = session.order?.[e.position];
      return behind ? `Arkadaki ${behind.driver.name} ile fark ${n1(e.gapBehind ?? 0)} saniye.` : 'Arkanda kimse yok.';
    }
    case 'strategy': {
      const lapsLeft = session.settings.laps - e.lap + 1;
      const wear = Math.max(...car.tyreWear);
      const perLap = car.tyreLaps > 0 ? wear / car.tyreLaps : 0.03;
      const lifeLeft = perLap > 0 ? Math.max(0, Math.floor((0.75 - wear) / perLap)) : 99;
      const dry = [...e.compoundsUsed].filter(c => 'SMH'.includes(c));
      const needTwo = session.settings.session === 'race' && session.settings.laps / Math.max(1, session.track.def.laps) >= 0.25 && session.wet < 0.25 && new Set(dry).size < 2;
      if (session.wet > 0.3 && COMPOUNDS[car.compound].wet === 0) return 'Pist ıslak! Hemen ara lastiğe geçmeliyiz. Box, box.';
      if (lapsLeft <= 1) return 'Pit yok, bitişe kadar git.';
      let msg = `Kalan ${lapsLeft} tur. Lastik ömrü tahminen ${lifeLeft} tur.`;
      if (needTwo) msg += ' Kurallar gereği iki farklı kuru lastik kullanmamız gerekiyor.';
      if (lifeLeft < lapsLeft || needTwo) msg += ` Pit penceresi: ${Math.max(e.lap, e.lap + Math.min(lifeLeft, lapsLeft - 1) - 1)}. tur civarı, ${lapsLeft > 15 ? 'sert' : 'orta'} lastik öneriyoruz.`;
      else msg += ' Pit yapmadan bitirebiliriz.';
      if (session.flags.sc || session.flags.vsc) msg += ' Güvenlik aracı dönemi ucuz pit fırsatı!';
      return msg;
    }
    case 'teammate': {
      const tm = session.entries.find(o => o !== e && o.team.id === e.team.id);
      if (!tm) return 'Takım arkadaşın bu oturumda yok.';
      return `${tm.driver.name} şu an ${tm.position}. sırada${tm.retired ? ', ancak yarış dışı kaldı' : ''}.`;
    }
    case 'championship': {
      if (!champ) return 'Bu tek yarış; şampiyona puanı hesaplanmıyor.';
      const sorted = Object.entries(champ.drivers).sort((a, b) => b[1] - a[1]);
      const k = sorted.findIndex(([id]) => id === e.id);
      const pts = champ.drivers[e.id] || 0;
      const lead = sorted[0];
      return k === 0 ? `Şampiyonada ${pts} puanla lidersin.` : `Şampiyonada ${k + 1}. sıradasın, ${pts} puan. Lidere farkın ${lead[1] - pts} puan.`;
    }
  }
  return 'Anlaşılmadı, tekrar et.';
}
