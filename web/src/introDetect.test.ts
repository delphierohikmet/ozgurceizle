import {beforeEach, describe, expect, it} from 'vitest';

import {FPS, findTemplateStart, introTemplate, learnFromEpisode, newPrint} from './introDetect';

/** Tekrarlanabilir rastgele kareler. */
function random(seed: number) {
  let x = seed;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x >>> 0 || 1;
  };
}

/** Rastgele bir bölüm; `introAt` saniyesinde ortak jenerik (30 sn) geçer. */
function episode(seed: number, introAt: number): Uint32Array {
  const next = random(seed);
  const print = newPrint().map(() => next());
  const intro = random(999);
  for (let i = 0; i < 30 * FPS; i += 1) print[introAt * FPS + i] = intro();
  return print;
}

beforeEach(() => window.localStorage.clear());

describe('jenerik bulucu', () => {
  it('iki bölümde ortak geçen jeneriği öğrenir ve üçüncüde başını bulur', async () => {
    expect(await learnFromEpisode('dizi', '1x1', episode(1, 60))).toBe(false);
    expect(await learnFromEpisode('dizi', '1x2', episode(2, 95))).toBe(true);
    const template = introTemplate('dizi')!;
    expect(Math.abs(template.length - 30 * FPS)).toBeLessThan(10);
    const start = findTemplateStart(episode(3, 40), template, 46 * FPS)!;
    expect(Math.abs(start - 40 * FPS)).toBeLessThan(10);
  }, 20_000);

  it('şablonu çıkmayan diziler depoyu doldurmaz', async () => {
    for (let i = 1; i <= 12; i += 1) await learnFromEpisode(`dizi-${i}`, '1x1', episode(i, 60));
    const saved = window.localStorage.getItem('ozgurceizle.introPrints.v1')!;
    expect(Object.keys(JSON.parse(saved))).toHaveLength(6);
  });
});
