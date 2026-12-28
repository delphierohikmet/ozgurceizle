import {describe, expect, it} from 'vitest';

import {indexCatalog, isNearPrefix, quickSearch} from './quickSearch';
import {sampleItem} from './testUtils';

const titles = ['Lostland', 'Lost', 'The Last of Us', 'Yüzüklerin Efendisi: İki Kule', 'Breaking Bad', 'Kayıp Balık Nemo', 'El Camino: A Breaking Bad Movie', 'Başlangıç', '千と千尋の神隠し'];
const index = indexCatalog(titles.map(title => ({...sampleItem(title), title, originalTitle: title === 'Başlangıç' ? 'Inception' : null})));
const find = (query: string, limit?: number) => quickSearch(index, query, limit).map(i => i.title);

describe('quickSearch', () => {
  it('aynen tutanı öne, içinde geçeni arkaya koyar', () => {
    expect(find('lost')).toEqual(['Lost', 'Lostland']);
    expect(find('breaking bad')).toEqual(['Breaking Bad', 'El Camino: A Breaking Bad Movie']);
  });

  it('Türkçe harf, noktalama ve sözcük sırasına takılmaz', () => {
    expect(find('yuzuklerin efendisi iki')).toEqual(['Yüzüklerin Efendisi: İki Kule']);
    expect(find('nemo kayip')).toEqual(['Kayıp Balık Nemo']);
  });

  it('özgün adla ve Latin dışı adla bulur', () => {
    expect(find('incep')).toEqual(['Başlangıç']);
    expect(find('千尋')).toEqual(['千と千尋の神隠し']);
  });

  it('ufak yazım hatalarını hoş görür', () => {
    expect(find('braeking')).toEqual(['Breaking Bad', 'El Camino: A Breaking Bad Movie']);
    expect(find('yuzuk efendsi')).toEqual(['Yüzüklerin Efendisi: İki Kule']);
    expect(find('incpetion')).toEqual(['Başlangıç']);
  });

  it('kısa sözcükte ve ilgisiz metinde tahmin yürütmez', () => {
    expect(find('lsa')).toEqual([]);
    expect(find('matrix')).toEqual([]);
    expect(find('  !? ')).toEqual([]);
  });

  it('sınırı aşmaz', () => expect(find('l', 1)).toHaveLength(1));
});

describe('isNearPrefix', () => {
  it('eksik, fazla, yanlış ve yer değişmiş harfi bir hata sayar', () => {
    for (const typed of ['brekin', 'breaaking', 'breeking', 'braeking']) expect(isNearPrefix(typed, 'breaking', 1)).toBe(true);
    expect(isNearPrefix('brikeng', 'breaking', 1)).toBe(false);
  });
});
