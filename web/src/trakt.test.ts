import {beforeEach, describe, expect, it, vi} from 'vitest';

import {sampleEpisode, sampleItem} from './testUtils';

vi.mock('@tauri-apps/api/core', () => ({invoke: vi.fn()}));

type Handler = (body: Record<string, unknown> | null, auth: string | null) => {status?: number; body?: unknown};
const calls: string[] = [];

/** Trakt'ın yerine geçen küçük sunucu: "YÖNTEM /yol" → yanıt. */
function serve(routes: Record<string, Handler>) {
  calls.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const route = `${init.method ?? 'GET'} ${url.replace('https://api.trakt.tv', '')}`;
    calls.push(route);
    const handler = routes[route];
    if (!handler) return new Response('', {status: 404});
    const headers = init.headers as Record<string, string>;
    const {status = 200, body = {}} = handler(init.body ? JSON.parse(String(init.body)) : null, headers.Authorization ?? null);
    return new Response(JSON.stringify(body), {status});
  });
}

const now = () => Math.floor(Date.now() / 1000);

async function connected(token: Partial<Record<string, unknown>> = {}) {
  vi.resetModules();
  window.localStorage.setItem('ozgurceizle.trakt.clientId.v1', 'uygulama');
  window.localStorage.setItem(
    'ozgurceizle.trakt.token.v1',
    JSON.stringify({accessToken: 'eski', refreshToken: 'yenile', expiresIn: 86_400, createdAt: now(), ...token}),
  );
  return {trakt: await import('./trakt'), history: await import('./history')};
}

const empty = {
  'GET /sync/watched/movies': () => ({body: []}),
  'GET /sync/watched/shows': () => ({body: []}),
  'GET /sync/watchlist/movies': () => ({body: []}),
  'GET /sync/watchlist/shows': () => ({body: []}),
};
const renewal: Handler = () => ({body: {access_token: 'yeni', refresh_token: 'yenile2', expires_in: 86_400, created_at: now()}});

beforeEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('oturum', () => {
  it('süresi dolan belirteç istekten önce bir kez yenilenir', async () => {
    const {trakt} = await connected({createdAt: now() - 90_000});
    serve({...empty, 'POST /oauth/token': renewal});
    await trakt.importTraktLibrary([]);
    expect(calls.filter(c => c === 'POST /oauth/token')).toHaveLength(1);
    expect(trakt.getTraktToken()).toMatchObject({accessToken: 'yeni', refreshToken: 'yenile2'});
  });

  it('sunucu 401 verirse yenilenip aynı istek tekrarlanır', async () => {
    const {trakt} = await connected();
    const guarded: Handler = (_body, auth) => (auth === 'Bearer yeni' ? {body: []} : {status: 401});
    serve({
      'GET /sync/watched/movies': guarded,
      'GET /sync/watched/shows': guarded,
      'GET /sync/watchlist/movies': guarded,
      'GET /sync/watchlist/shows': guarded,
      'POST /oauth/token': renewal,
    });
    await expect(trakt.importTraktLibrary([])).resolves.toMatchObject({watchedTotal: 0});
  });

  it('yenileme reddedilirse bağlantı kesilir', async () => {
    const {trakt} = await connected({createdAt: now() - 90_000});
    serve({...empty, 'POST /oauth/token': () => ({status: 400})});
    await expect(trakt.importTraktLibrary([])).rejects.toThrow('Yeniden bağlan');
    expect(trakt.isTraktConnected()).toBe(false);
  });

  it('yenileme sırasında sunucu hatası bağlantıyı koparmaz', async () => {
    const {trakt} = await connected({createdAt: now() - 90_000});
    serve({...empty, 'POST /oauth/token': () => ({status: 503})});
    await expect(trakt.importTraktLibrary([])).rejects.toThrow('503');
    expect(trakt.isTraktConnected()).toBe(true);
  });
});

describe('içe aktarma', () => {
  const show = sampleItem('Örnek Dizi', {mediaType: 'series'});
  const row = {show: {title: 'Örnek Dizi', ids: {trakt: 7}}, seasons: [{number: 0, episodes: [{number: 1}]}, {number: 1, episodes: [{number: 1}, {number: 2}]}]};

  it('yarım kalan dizi bitmiş sayılmaz, sıradaki bölüm Trakt’tan gelir', async () => {
    const {trakt, history} = await connected();
    serve({
      ...empty,
      'GET /sync/watched/shows': () => ({body: [row]}),
      'GET /shows/7/progress/watched': () => ({body: {next_episode: {season: 1, number: 3, title: 'Üç'}}}),
    });
    await trakt.importTraktLibrary([show]);
    const entry = history.historyEntryFor(show);
    expect(Object.keys(entry!.episodes)).toEqual(['s1e1', 's1e2']);
    expect(history.isWatched(show)).toBe(false);
    expect(history.continueEpisode(entry)?.episode).toMatchObject({season: 1, episode: 3});
  });

  it('sırada bölüm yoksa dizi izlenmiş sayılır', async () => {
    const {trakt, history} = await connected();
    serve({
      ...empty,
      'GET /sync/watched/shows': () => ({body: [row]}),
      'GET /shows/7/progress/watched': () => ({body: {next_episode: null}}),
    });
    await trakt.importTraktLibrary([show]);
    expect(history.isWatched(show)).toBe(true);
  });
});

describe('gönderme', () => {
  const film = sampleItem('Sintel', {year: '2010'});
  const routes = {
    'POST /scrobble/start': () => ({status: 201}),
    'POST /scrobble/pause': () => ({status: 201}),
    'POST /scrobble/stop': () => ({status: 201}),
  };

  it('kullanıcı açmadıkça hiçbir istek atılmaz', async () => {
    const {trakt} = await connected();
    serve(routes);
    const session = trakt.createScrobbler(film, null);
    session.update(true, 10, 100);
    session.stop(90, 100);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(calls).toEqual([]);
  });

  it('durum değiştikçe sırayla bildirilir; tekrarlar atlanır', async () => {
    const {trakt} = await connected();
    serve(routes);
    trakt.setTraktScrobble(true);
    const session = trakt.createScrobbler(sampleItem('Örnek Dizi', {mediaType: 'series'}), sampleEpisode(1, 2));
    session.update(false, 5, 100);
    session.update(true, 10, 100);
    session.update(true, 20, 100);
    session.update(false, 30, 100);
    session.update(true, 31, 100);
    session.stop(95, 100);
    session.stop(95, 100);
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    expect(calls.map(c => c.split('/').at(-1))).toEqual(['start', 'pause', 'start', 'stop']);
  });
});
