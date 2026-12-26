import {beforeEach, describe, expect, it, vi} from 'vitest';

import {sampleEpisode, sampleItem} from './testUtils';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));

const HISTORY = 'ozgurceizle.history.v1';
const LISTS = 'ozgurceizle.lists.v1';
const STATS = 'ozgurceizle.stats.v1';

const put = (key: string, value: unknown) => window.localStorage.setItem(key, JSON.stringify(value));
const get = (key: string) => JSON.parse(window.localStorage.getItem(key) ?? 'null');
const packet = (data: Record<string, unknown>) => JSON.stringify({format: 'ozgurceizle-transfer', version: 1, createdAt: 1, data});
const done = (updatedAt: number) => ({position: 1, duration: 1, finished: true, updatedAt});

async function fresh() {
  vi.resetModules();
  return import('./transfer');
}

beforeEach(() => window.localStorage.clear());

const show = sampleItem('Örnek Dizi', {mediaType: 'series'});
const entry = (updatedAt: number, episode: number, watched: number[]) => ({
  ...done(updatedAt),
  key: 'series|ornek dizi',
  item: show,
  episode: sampleEpisode(1, episode),
  next: null,
  episodes: Object.fromEntries(watched.map(n => [`s1e${n}`, done(updatedAt)])),
});

describe('aktarım', () => {
  it('iki cihazda izlenen bölümler birleşir, son kalınan yer yeni olandan gelir', async () => {
    put(HISTORY, {'series|ornek dizi': entry(100, 3, [1, 2, 3])});
    const {applyPacket} = await fresh();
    expect(applyPacket(packet({history: {'series|ornek dizi': entry(200, 4, [4])}}))).toEqual({titles: 1, lists: 0});
    const merged = get(HISTORY)['series|ornek dizi'];
    expect(Object.keys(merged.episodes).sort()).toEqual(['s1e1', 's1e2', 's1e3', 's1e4']);
    expect(merged.episode.episode).toBe(4);
  });

  it('aynı paketi iki kez almak bir şeyi değiştirmez', async () => {
    put(STATS, {days: {'2026-12-01': {movie: 60, series: 0, live: 0}}, titles: {Sintel: {seconds: 60, kind: 'movie', lastAt: 1}}});
    put(HISTORY, {'series|ornek dizi': entry(100, 3, [1, 2, 3])});
    put('ozgurceizle.tastes.v1', {'movie|sintel': {taste: 'like', item: sampleItem('Sintel'), at: 5}});
    const {applyPacket, buildPacket} = await fresh();
    const own = buildPacket();
    const before = {history: get(HISTORY), stats: get(STATS), tastes: get('ozgurceizle.tastes.v1')};
    applyPacket(own);
    applyPacket(own);
    expect({history: get(HISTORY), stats: get(STATS), tastes: get('ozgurceizle.tastes.v1')}).toEqual(before);
  });

  it('aynı adlı listeler birleşir, yerleşik liste kimliğiyle eşleşir', async () => {
    put(LISTS, [
      {id: 'later', name: 'İzlemek istediklerim', createdAt: 0, entries: [{key: 'movie|a', addedAt: 1}]},
      {id: 'x1', name: 'Klasikler', createdAt: 1, entries: []},
    ]);
    const {applyPacket} = await fresh();
    const result = applyPacket(
      packet({
        lists: [
          {id: 'later', name: 'Sonra izle', createdAt: 0, entries: [{key: 'movie|a', addedAt: 1}, {key: 'movie|b', addedAt: 2}]},
          {id: 'y9', name: ' KLASİKLER ', createdAt: 1, entries: [{key: 'movie|c', addedAt: 3}]},
          {id: 'bozuk'},
        ],
      }),
    );
    expect(result.lists).toBe(2);
    const lists = get(LISTS);
    expect(lists.map((l: {id: string}) => l.id)).toEqual(['later', 'x1']);
    expect(lists[0].entries.map((e: {key: string}) => e.key)).toEqual(['movie|b', 'movie|a']);
    expect(lists[1].entries).toHaveLength(1);
  });

  it('yabancı ya da bozuk dosya anlaşılır hata verir ve hiçbir şey yazmaz', async () => {
    const {applyPacket} = await fresh();
    for (const raw of ['', 'merhaba', 'null', '[]', '{"format":"baska","data":{}}']) {
      expect(() => applyPacket(raw)).toThrow('Bu bir Özgürce İzle aktarımı değil');
    }
    expect(window.localStorage.length).toBe(0);
  });

  it('pakette olmayan parçalara dokunulmaz', async () => {
    put(HISTORY, {'series|ornek dizi': entry(100, 3, [1])});
    const {applyPacket} = await fresh();
    applyPacket(packet({favorites: ['trt1', 5, 'trt1']}));
    expect(get('ozgurceizle.liveFavorites')).toEqual(['trt1']);
    expect(get(HISTORY)['series|ornek dizi'].updatedAt).toBe(100);
    expect(get(LISTS)).toBeNull();
  });
});
