import {expect, it} from 'vitest';

import {moveFavorite, toggleFavorite} from './liveFavorites';

const saved = () => JSON.parse(window.localStorage.getItem('ozgurceizle.liveFavorites')!) as string[];

it('sıralama, ekranda görünmeyen favorileri atlar', () => {
  for (const id of ['a', 'gizli', 'b', 'c']) toggleFavorite(id);
  const shown = ['a', 'b', 'c'];
  moveFavorite('b', -1, shown);
  expect(saved().filter(id => id !== 'gizli')).toEqual(['b', 'a', 'c']);
  moveFavorite('b', 1, ['b', 'a', 'c']);
  expect(saved().filter(id => id !== 'gizli')).toEqual(['a', 'b', 'c']);
  moveFavorite('a', -1, shown);
  expect(saved()).toHaveLength(4);
});
