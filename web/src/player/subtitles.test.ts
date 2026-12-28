import {describe, expect, it} from 'vitest';

import {cueAt, parseWebVTT, rateLabel} from './playerUtils';

describe('altyazı', () => {
  it('üst üste binen satırların hepsini gösterir, uzun süreni kaçırmaz', () => {
    const cues = parseWebVTT(`WEBVTT

00:02.000 --> 00:04.000
Kısa

00:00.000 --> 00:10.000
Uzun

00:05.000 --> 00:06.000
<i>Son</i>
`);
    expect(cueAt(cues, 3)).toBe('Uzun\nKısa');
    expect(cueAt(cues, 5.5)).toBe('Uzun\nSon');
    expect(cueAt(cues, 8)).toBe('Uzun');
    expect(cueAt(cues, 10)).toBe('');
    expect(cueAt([], 1)).toBe('');
  });

  it('art arda satırlarda sınırda yalnız yenisini gösterir', () => {
    const cues = parseWebVTT('WEBVTT\n\n00:01.000 --> 00:02.000\nA\n\n00:02.000 --> 00:03.000\nB\n');
    expect(cueAt(cues, 2)).toBe('B');
  });

  it('konum etiketini, satır sonunu ve boş satırsız dosyayı çözer', () => {
    const cues = parseWebVTT('1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Üstte<br>iki satır\n2\n00:00:03,000 --> 00:00:04,000\nSonraki\n');
    expect(cues.map(c => c.text)).toEqual(['Üstte\niki satır', 'Sonraki']);
  });
});

it('hız etiketi dile göre yazılır', () => {
  expect(rateLabel(1.25)).toBe('1,25×');
  expect(rateLabel(1)).toBe('Normal');
});
