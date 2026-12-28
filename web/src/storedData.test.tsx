import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {beforeEach, expect, it, vi} from 'vitest';

import {sampleEpisode, sampleItem} from './testUtils';

/** Uygulamanın kaynak kodunda adı geçen bütün kayıt anahtarları. */
const SOURCES = import.meta.glob<string>('./**/*.{ts,tsx}', {query: '?raw', import: 'default', eager: true});
const KEYS = [...new Set(Object.values(SOURCES).flatMap(text => [...text.matchAll(/'(ozgurceizle[.:][\w.:-]+)'/g)].map(m => m[1]!)))];

const BROKEN: Record<string, string> = {
  'yarım JSON': '{"yarım',
  null: 'null',
  sayı: '42',
  metin: '"metin"',
  'karışık dizi': '[null,1,"x",{},[]]',
  'karışık nesne':
    '{"a":null,"b":1,"c":{},"d":"x","e":[null],"lists":5,"days":{"2026-01-01":null},"titles":3,"items":[null,{}],"picture":null,"item":null}',
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.localStorage.clear();
  vi.resetModules();
});

/** Depoyu okuyan her modülü yükler ve ilk ekranın çağırdığı okumaları yapar. */
async function readEverything() {
  const film = sampleItem('Film');
  const dizi = sampleItem('Dizi', {mediaType: 'series', episodes: [sampleEpisode(1, 1)]});
  const catalog = [film, dizi];
  const profiles = await import('./profiles');
  profiles.selectProfile(profiles.getProfiles()[0]!.id);
  const [history, lists, tastes, follow, people, stats, audio, intro, detect, health, recent, random, live, settings, downloads, parental, anime, cache, log, iptv, favorites, prefs] =
    await Promise.all([
      import('./history'), import('./lists'), import('./tastes'), import('./follow'), import('./personFollow'), import('./stats'),
      import('./audioPref'), import('./intro'), import('./introDetect'), import('./health'), import('./recentSearches'), import('./randomFilters'),
      import('./liveExtras'), import('./settings'), import('./downloads'), import('./parental'), import('./aniskip'), import('./catalogCache'),
      import('./errorLog'), import('./iptvStore'), import('./liveFavorites'), import('./player/playerPrefs'),
    ]);
  await Promise.all([import('./cast'), import('./trakt'), import('./avatars'), import('./artwork'), import('./meta'), import('./player/miniPlayer')]);

  function Probe() {
    history.useContinueWatching(catalog);
    history.useFinishedEntries();
    lists.useLists().forEach(list => lists.listItems(list, catalog));
    lists.useListIdsFor(film);
    tastes.useForYou(catalog);
    follow.useNewEpisodeSeries(catalog);
    people.useIsFollowingPerson(1);
    stats.summarize(stats.useStats());
    recent.useRecentSearches().forEach(q => q.trim());
    live.useHiddenChannelIds();
    live.useRecentChannelIds();
    live.hasReminder(live.useReminders(), 'k', 1);
    settings.useSettings();
    favorites.useFavoriteIds();
    iptv.useIptvConfig().lists.forEach(iptv.toSource);
    return null;
  }
  const box = document.createElement('main');
  const root = createRoot(box);
  act(() => root.render(<Probe />));
  act(() => root.unmount());

  const source = {label: '[Site] Dublaj', streamUrl: 'x', referer: '', subtitles: []};
  const stream = {streamUrl: 'x', referer: '', subtitles: [], sources: [source, {...source, label: 'Altyazılı'}]} as never;
  audio.preferAudio(stream, dizi.url);
  health.sortByHealth(stream);
  health.recordSourceResult('[a] x', true);
  intro.introFor('a');
  detect.introTemplate('a');
  random.randomPool(catalog, random.getRandomFilters());
  downloads.getDownloadSettings();
  parental.isAgeBlocked(film);
  anime.isAnimeSeries(dizi);
  cache.cachedCatalog()?.items.forEach(i => i.title.trim());
  log.errorLogCount();
  void prefs;
  // Bozuk kayıttan sonra yazma da çalışmalı.
  settings.updateSettings({tvLayout: true});
  stats.addWatchTime(60, 'movie', 'Film');
  lists.addToList(lists.FAVORITES_ID, film);
  history.recordProgress(film, null, 100, 1000);
  tastes.setTaste(film, 'like');
  expect(lists.getLists().find(l => l.id === lists.FAVORITES_ID)?.entries).toHaveLength(1);
}

it('kaynak kodundaki kayıt anahtarlarını bulur', () => {
  expect(KEYS.length).toBeGreaterThan(40);
});

it.each(Object.entries(BROKEN))('bozuk kayıtla açılır: %s', async (_name, value) => {
  for (const key of KEYS) window.localStorage.setItem(key, value);
  await readEverything();
});
