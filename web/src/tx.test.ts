import {afterEach, describe, expect, it} from 'vitest';

import {EN} from './i18n.en';
import {setDictionary, tx, uiLocale} from './tx';

afterEach(() => setDictionary(null));

describe('tx', () => {
  it('Türkçede metni olduğu gibi, değerleri yerine koyarak verir', () => {
    expect(tx('Kapat')).toBe('Kapat');
    expect(tx('{0} yeni bölüm', 3)).toBe('3 yeni bölüm');
    expect(uiLocale()).toBe('tr-TR');
  });

  it('İngilizcede sözlüğü ve sayıya göre tekil/çoğulu kullanır', () => {
    setDictionary(EN);
    expect(tx('Kapat')).toBe('Close');
    expect(tx('{0} yeni bölüm', 1)).toBe('1 new episode');
    expect(tx('{0} yeni bölüm', 4)).toBe('4 new episodes');
    expect(tx('{0}: {1} satırdan {2} tanesi katalogda bulundu', 'IMDb', 10, 4)).toBe('IMDb: 4 of 10 rows found in the catalog');
    expect(uiLocale()).toBe('en-GB');
  });

  it('karşılığı olmayan metni ve değerin içindeki {0}’ı bozmaz', () => {
    setDictionary(EN);
    expect(tx('sözlükte olmayan')).toBe('sözlükte olmayan');
    expect(tx('{0} oynatılıyor', '{0} $& film')).toBe('Playing {0} $& film');
  });
});

const sources = import.meta.glob<string>(['./**/*.{ts,tsx}', '!./**/*.test.*', '!./tx.ts', '!./i18n.en.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

/** Kaynaktaki bütün tx('…') metinleri. */
function usedTexts(): Map<string, string> {
  const found = new Map<string, string>();
  for (const [file, source] of Object.entries(sources)) {
    for (const [, , raw] of source.matchAll(/\btx\(\s*(['"])((?:(?!\1)[^\\]|\\.)*)\1/g)) found.set(raw.replace(/\\(.)/g, '$1'), file);
  }
  return found;
}

const slots = (text: string) => [...new Set([...text.matchAll(/\{(\d+)/g)].map(m => m[1]))].sort().join();

describe('İngilizce sözlük', () => {
  const used = usedTexts();

  it('kodda geçen her metnin karşılığını içerir', () => {
    const missing = [...used].filter(([text]) => EN[text] === undefined).map(([text, file]) => `${file}: ${text}`);
    expect(used.size).toBeGreaterThan(500);
    expect(missing).toEqual([]);
  });

  it('metindeki değer yerlerini korur', () => {
    const broken = Object.entries(EN).filter(([tr, en]) => slots(tr) !== slots(en)).map(([tr]) => tr);
    expect(broken).toEqual([]);
  });
});
