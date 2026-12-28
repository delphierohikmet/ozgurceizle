import {describe, expect, it} from 'vitest';

import {matchCatalog} from './TmdbCards';
import {sampleItem} from './testUtils';
import {titleKey} from './titleKey';

describe('titleKey', () => {
  it('Türkçe harfleri ve noktalamayı sadeleştirir', () => {
    expect(titleKey('Yüzüklerin Efendisi: İki Kule')).toBe('yuzuklerin efendisi iki kule');
    expect(titleKey('IŞIĞIN Kızı — 2')).toBe('isigin kizi 2');
    expect(titleKey(null)).toBe('');
  });

  it('Latin dışı başlıklar birbirinden ayrı kalır', () => {
    const titles = ['기생충', '오징어 게임', '千と千尋の神隠し', 'Сталкер', 'Αγγελος', 'جدایی'];
    const keys = titles.map(titleKey);
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(titles.length);
    expect(titleKey('오징어 게임!')).toBe(titleKey('오징어  게임'));
  });

  it('yalnızca simge olan başlık boş kalmaz', () => {
    expect(titleKey('$')).toBe('$');
  });
});

describe('matchCatalog', () => {
  it('özgün adı Latin dışı olan yapımı başka bir yapımla eşleştirmez', () => {
    const parasite = sampleItem('Parazit', {originalTitle: '기생충', year: '2019'});
    const wanted = {id: 1, type: 'movie' as const, title: 'Yanıyor', originalTitle: '버닝', year: '2018', backdropPath: null, posterPath: null};
    expect(matchCatalog([parasite], wanted)).toBeNull();
    expect(matchCatalog([parasite], {...wanted, originalTitle: '기생충', year: '2019'})).toBe(parasite);
  });
});
