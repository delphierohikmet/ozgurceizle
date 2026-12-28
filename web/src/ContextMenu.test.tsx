import {beforeEach, expect, it, vi} from 'vitest';

import type {MediaItem} from './api';
import {itemEntries} from './ContextMenu';
import {forgetEntry, historyKey, isWatched} from './history';
import {FAVORITES_ID, getLists, removeFromList} from './lists';

const film = {title: 'Deneme', url: 'https://ornek/film', mediaType: 'movie', episodes: [], poster: ''} as unknown as MediaItem;
const dizi = {...film, title: 'Dizi', url: 'https://ornek/dizi', mediaType: 'series'} as MediaItem;

const labels = (item: MediaItem) => itemEntries(item, () => {}, () => {}).map(e => e.label);
const run = (item: MediaItem, label: string, notify = vi.fn()) => {
  itemEntries(item, notify, () => {}).find(e => e.label === label)!.run();
  return notify;
};

beforeEach(() => {
  removeFromList(FAVORITES_ID, film);
  forgetEntry(historyKey(film));
});

it('listeye ekler ve etiketi çevirir', () => {
  const notify = run(film, '“Favorilerim” listesine ekle');
  expect(notify).toHaveBeenCalledWith('Deneme → “Favorilerim”');
  expect(getLists().find(l => l.id === FAVORITES_ID)?.entries).toHaveLength(1);
  expect(labels(film)).toContain('“Favorilerim” listesinden çıkar');
});

it('izlendi işaretler, sonra geçmişten kaldırır', () => {
  run(film, 'İzlendi olarak işaretle');
  expect(isWatched(film)).toBe(true);
  expect(labels(film)).not.toContain('İzlendi olarak işaretle');
  run(film, 'Geçmişten kaldır');
  expect(isWatched(film)).toBe(false);
  expect(labels(film)).not.toContain('Geçmişten kaldır');
});

it('dizide izlendi işareti yok; oynatma verilmezse gösterilmez', () => {
  expect(labels(dizi)).not.toContain('İzlendi olarak işaretle');
  expect(itemEntries(dizi, () => {}).map(e => e.label)).not.toContain('Oynat');
});
