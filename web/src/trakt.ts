/**
 * Trakt.tv entegrasyonu: OAuth Device Code akışı, token saklama ve yenileme,
 * izlenenler/izleme listesi içe aktarma ve (kullanıcı açarsa) izlenenleri gönderme.
 */
import {useSyncExternalStore} from 'react';

import type {EpisodeItem, MediaItem} from './api';
import {currentTmdbId} from './artwork';
import {importWatchedEpisodes, markWatched} from './history';
import {WATCH_LATER_ID, addToList} from './lists';
import {scopedKey} from './profiles';
import {titleKey} from './titleKey';
import {tx} from './tx';

const TRAKT_API = 'https://api.trakt.tv';
const CLIENT_ID_KEY = 'ozgurceizle.trakt.clientId.v1';
const CLIENT_SECRET_KEY = 'ozgurceizle.trakt.clientSecret.v1';
const TOKEN_KEY = 'ozgurceizle.trakt.token.v1';
const SCROBBLE_KEY = 'ozgurceizle.trakt.scrobble.v1';
/** Süresinin dolmasına bundan az kalan belirteç, istekten önce yenilenir (saniye). */
const REFRESH_MARGIN_S = 10 * 60;

export interface TraktToken {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  createdAt: number;
  tokenType: string;
  scope: string;
}

export interface TraktDeviceCode {
  deviceCode: string;
  userCode: string;
  verificationUrl: string;
  expiresIn: number;
  interval: number;
}

export type TraktPollResult =
  | {status: 'authorized'; token: TraktToken}
  | {status: 'pending'}
  | {status: 'slow_down'}
  | {status: 'expired'}
  | {status: 'denied'}
  | {status: 'error'; message: string};

export interface TraktImportResult {
  watchedTotal: number;
  watchedMatched: number;
  watchlistTotal: number;
  watchlistMatched: number;
}

export interface TraktState {
  clientId: string;
  clientSecret: string;
  token: TraktToken | null;
  connected: boolean;
  /** Bu profilde izlenenler Trakt'a gönderilsin mi (varsayılan kapalı). */
  scrobble: boolean;
}

function readString(key: string): string {
  try {
    return window.localStorage.getItem(key)?.trim() ?? '';
  } catch {
    return '';
  }
}

function writeString(key: string, value: string) {
  try {
    const clean = value.trim();
    if (clean) window.localStorage.setItem(key, clean);
    else window.localStorage.removeItem(key);
  } catch {
    // Depolama kapalı.
  }
}

function readToken(): TraktToken | null {
  try {
    const raw = window.localStorage.getItem(TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TraktToken>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : '',
      expiresIn: typeof parsed.expiresIn === 'number' ? parsed.expiresIn : 0,
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
      tokenType: typeof parsed.tokenType === 'string' ? parsed.tokenType : 'bearer',
      scope: typeof parsed.scope === 'string' ? parsed.scope : 'public',
    };
  } catch {
    return null;
  }
}

function saveToken(token: TraktToken | null) {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Depolama kapalı.
  }
}

function buildSnapshot(): TraktState {
  const clientId = readString(CLIENT_ID_KEY);
  const clientSecret = readString(CLIENT_SECRET_KEY);
  const token = readToken();
  return {
    clientId,
    clientSecret,
    token,
    connected: Boolean(clientId && token?.accessToken),
    scrobble: readString(scopedKey(SCROBBLE_KEY)) === '1',
  };
}

let snapshot: TraktState = typeof window !== 'undefined' ? buildSnapshot() : {clientId: '', clientSecret: '', token: null, connected: false, scrobble: false};
const listeners = new Set<() => void>();

function emit() {
  snapshot = buildSnapshot();
  listeners.forEach(fn => fn());
}

export function getTraktClientId(): string {
  return snapshot.clientId;
}

export function setTraktClientId(clientId: string) {
  writeString(CLIENT_ID_KEY, clientId);
  emit();
}

export function getTraktClientSecret(): string {
  return snapshot.clientSecret;
}

export function setTraktClientSecret(clientSecret: string) {
  writeString(CLIENT_SECRET_KEY, clientSecret);
  emit();
}

export function getTraktToken(): TraktToken | null {
  return snapshot.token;
}

export function isTraktConnected(): boolean {
  return snapshot.connected;
}

export function setTraktScrobble(on: boolean) {
  writeString(scopedKey(SCROBBLE_KEY), on ? '1' : '');
  emit();
}

export function disconnectTrakt() {
  saveToken(null);
  emit();
}

export function useTraktState(): TraktState {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => snapshot,
  );
}

function traktHeaders(clientId: string, accessToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'trakt-api-version': '2',
    'trakt-api-key': clientId,
  };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  return headers;
}

/** OAuth Device Code ister: kullanıcı kodu ve doğrulama adresini döner. */
export async function requestDeviceCode(clientId = getTraktClientId()): Promise<TraktDeviceCode> {
  const cid = clientId.trim();
  if (!cid) throw new Error(tx('Önce Trakt Client ID gir.'));
  const res = await fetch(`${TRAKT_API}/oauth/device/code`, {
    method: 'POST',
    headers: traktHeaders(cid),
    body: JSON.stringify({client_id: cid}),
  });
  if (!res.ok) {
    throw new Error(tx('Trakt cihaz kodu alınamadı (HTTP {0}). Client ID değerini kontrol et.', res.status));
  }
  const data = (await res.json()) as {
    device_code: string;
    user_code: string;
    verification_url: string;
    expires_in: number;
    interval: number;
  };
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUrl: data.verification_url,
    expiresIn: data.expires_in,
    interval: Math.max(2, data.interval || 5),
  };
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  created_at?: number;
  token_type?: string;
  scope?: string;
}

function tokenFrom(data: TokenResponse): TraktToken {
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? '',
    expiresIn: data.expires_in ?? 86_400,
    createdAt: data.created_at ?? Math.floor(Date.now() / 1000),
    tokenType: data.token_type ?? 'bearer',
    scope: data.scope ?? 'public',
  };
}

/** Yenileme belirteci tek kullanımlıktır: aynı anda gelen istekler tek yenilemeyi paylaşır. */
let refreshing: Promise<TraktToken | null> | null = null;

/** Belirteci yeniler. Trakt reddederse bağlantı kesilir (null); ağ hatasında eskisi durur ve hata fırlatılır. */
function refreshToken(token: TraktToken): Promise<TraktToken | null> {
  refreshing ??= (async () => {
    const clientId = getTraktClientId();
    const clientSecret = getTraktClientSecret();
    const res = await fetch(`${TRAKT_API}/oauth/token`, {
      method: 'POST',
      headers: traktHeaders(clientId),
      body: JSON.stringify({
        refresh_token: token.refreshToken,
        client_id: clientId,
        ...(clientSecret ? {client_secret: clientSecret} : {}),
        redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(TRAKT_TIMEOUT_MS),
    });
    if (res.status === 400 || res.status === 401) {
      disconnectTrakt();
      return null;
    }
    if (!res.ok) throw new Error(tx('Trakt oturumu yenilenemedi (HTTP {0}).', res.status));
    const next = tokenFrom((await res.json()) as TokenResponse);
    saveToken(next);
    emit();
    return next;
  })().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

function isExpiring(token: TraktToken): boolean {
  if (!token.expiresIn || !token.createdAt) return false;
  return Date.now() / 1000 > token.createdAt + token.expiresIn - REFRESH_MARGIN_S;
}

/** Oturumla istek atar: süresi dolmak üzere olan ya da 401 alan belirteç bir kez yenilenir. Bağlı değilse null. */
async function traktFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  const clientId = getTraktClientId();
  let token = getTraktToken();
  if (!clientId || !token?.accessToken) return null;
  const send = (accessToken: string) =>
    fetch(`${TRAKT_API}${path}`, {
      ...init,
      headers: traktHeaders(clientId, accessToken),
      signal: AbortSignal.timeout(TRAKT_TIMEOUT_MS),
    });
  const canRefresh = Boolean(token.refreshToken);
  const wasExpiring = canRefresh && isExpiring(token);
  if (wasExpiring) token = await refreshToken(token);
  if (!token) return null;
  const res = await send(token.accessToken);
  if (res.status !== 401 || !canRefresh || wasExpiring) return res;
  const renewed = await refreshToken(token);
  return renewed ? send(renewed.accessToken) : null;
}

/** Cihaz kodu onaylandı mı diye sorar; onaylandıysa token'ı kaydeder. */
export async function pollDeviceToken(
  deviceCode: string,
  clientId = getTraktClientId(),
  clientSecret = getTraktClientSecret(),
): Promise<TraktPollResult> {
  const cid = clientId.trim();
  if (!cid) return {status: 'error', message: tx('Trakt Client ID eksik.')};
  const body: Record<string, string> = {
    code: deviceCode,
    client_id: cid,
  };
  if (clientSecret.trim()) body.client_secret = clientSecret.trim();

  const res = await fetch(`${TRAKT_API}/oauth/device/token`, {
    method: 'POST',
    headers: traktHeaders(cid),
    body: JSON.stringify(body),
  });

  if (res.status === 200) {
    const token = tokenFrom((await res.json()) as TokenResponse);
    saveToken(token);
    emit();
    return {status: 'authorized', token};
  }
  if (res.status === 400) return {status: 'pending'};
  if (res.status === 429) return {status: 'slow_down'};
  if (res.status === 410) return {status: 'expired'};
  if (res.status === 418) return {status: 'denied'};
  if (res.status === 404 || res.status === 409) {
    return {status: 'error', message: tx('Cihaz kodu geçersiz ya da daha önce kullanılmış.')};
  }
  return {status: 'error', message: tx('Trakt doğrulama hatası (HTTP {0}).', res.status)};
}

/* ───────────────────────── İçe aktarma ───────────────────────── */

interface TraktMediaStub {
  title?: string;
  year?: number | null;
  ids?: {trakt?: number | null; tmdb?: number | null; imdb?: string | null};
}

interface TraktWatchedMovie {
  movie?: TraktMediaStub;
}

interface TraktWatchedShow {
  show?: TraktMediaStub;
  seasons?: {number: number; episodes?: {number: number}[]}[];
}

interface TraktShowProgress {
  next_episode?: {season: number; number: number; title?: string | null} | null;
}

interface TraktWatchlistItem {
  type?: 'movie' | 'show';
  movie?: TraktMediaStub;
  show?: TraktMediaStub;
}

/**
 * Trakt kaydını katalogdaki içerikle eşleştirir. Katalog bir kez dizinlenir:
 * her kayıt için tüm kataloğu (ve TMDB kimliklerini) yeniden taramak yerine.
 */
function traktMatcher(catalog: MediaItem[]) {
  const byTmdb = new Map<string, MediaItem>();
  const byTitle = new Map<string, MediaItem[]>();
  for (const item of catalog) {
    const tmdbId = currentTmdbId(item);
    const idKey = tmdbId ? `${item.mediaType}:${tmdbId}` : '';
    if (idKey && !byTmdb.has(idKey)) byTmdb.set(idKey, item);
    const titles = new Set([titleKey(item.title), titleKey(item.originalTitle)]);
    for (const title of titles) {
      if (!title) continue;
      const key = `${item.mediaType}:${title}`;
      const list = byTitle.get(key);
      if (list) list.push(item);
      else byTitle.set(key, [item]);
    }
  }
  return (stub: TraktMediaStub | undefined, mediaType: 'movie' | 'series'): MediaItem | null => {
    if (!stub) return null;
    const tmdbId = stub.ids?.tmdb ?? null;
    if (tmdbId) {
      const byId = byTmdb.get(`${mediaType}:${tmdbId}`);
      if (byId) return byId;
    }
    const wanted = titleKey(stub.title);
    if (!wanted) return null;
    const stubYear = stub.year ?? 0;
    return (
      byTitle.get(`${mediaType}:${wanted}`)?.find(item => {
        const itemYear = parseInt(item.year ?? '', 10) || 0;
        return !stubYear || !itemYear || Math.abs(itemYear - stubYear) <= 1;
      }) ?? null
    );
  };
}

/** Trakt yanıt vermezse istek sonsuza dek beklemesin. */
const TRAKT_TIMEOUT_MS = 20000;

async function traktGet<T>(path: string): Promise<T> {
  const res = await traktFetch(path);
  if (!res || res.status === 401) {
    throw new Error(tx('Trakt oturumu geçersiz veya süresi dolmuş. Yeniden bağlan.'));
  }
  if (!res.ok) {
    throw new Error(tx('Trakt verisi alınamadı ({0}, HTTP {1}).', path, res.status));
  }
  return (await res.json()) as T;
}

const traktEpisode = (season: number, episode: number, title?: string | null) => ({season, episode, title: title ?? '', url: ''});

/**
 * İzlenen dizi: yalnızca gerçekten izlenen bölümler işaretlenir, sıradaki bölüm Trakt'tan
 * sorulur. (Bir bölümü izlenen dizi de "izlenenler"de gelir; bütünüyle bitmiş sayılmaz.)
 */
async function importShow(item: MediaItem, row: TraktWatchedShow): Promise<void> {
  const watched = (row.seasons ?? [])
    .filter(s => s.number > 0)
    .flatMap(s => (s.episodes ?? []).map(e => traktEpisode(s.number, e.number)));
  if (watched.length === 0) return;
  let next: ReturnType<typeof traktEpisode> | null = null;
  const id = row.show?.ids?.trakt;
  if (id) {
    try {
      const progress = await traktGet<TraktShowProgress>(`/shows/${id}/progress/watched`);
      const ep = progress.next_episode;
      if (ep) next = traktEpisode(ep.season, ep.number, ep.title);
    } catch {
      /* sıradaki bölüm bilinmeden de izlenenler işaretlenir */
    }
  }
  importWatchedEpisodes(item, watched, next);
}

/** Trakt izlenen film/dizi geçmişi ile izleme listesini yerel geçmiş ve listelere aktarır. */
export async function importTraktLibrary(catalog: MediaItem[]): Promise<TraktImportResult> {
  if (!isTraktConnected()) throw new Error(tx('Trakt bağlı değil.'));

  const [watchedMovies, watchedShows, watchlistMovies, watchlistShows] = await Promise.all([
    traktGet<TraktWatchedMovie[]>('/sync/watched/movies'),
    traktGet<TraktWatchedShow[]>('/sync/watched/shows'),
    traktGet<TraktWatchlistItem[]>('/sync/watchlist/movies'),
    traktGet<TraktWatchlistItem[]>('/sync/watchlist/shows'),
  ]);

  const matchTraktItem = traktMatcher(catalog);
  let watchedMatched = 0;
  for (const row of watchedMovies) {
    const match = matchTraktItem(row.movie, 'movie');
    if (match) {
      markWatched(match);
      watchedMatched += 1;
    }
  }
  for (const row of watchedShows) {
    const match = matchTraktItem(row.show, 'series');
    if (match) {
      await importShow(match, row);
      watchedMatched += 1;
    }
  }

  let watchlistMatched = 0;
  for (const row of watchlistMovies) {
    const match = matchTraktItem(row.movie, 'movie');
    if (match) {
      addToList(WATCH_LATER_ID, match);
      watchlistMatched += 1;
    }
  }
  for (const row of watchlistShows) {
    const match = matchTraktItem(row.show, 'series');
    if (match) {
      addToList(WATCH_LATER_ID, match);
      watchlistMatched += 1;
    }
  }

  return {
    watchedTotal: watchedMovies.length + watchedShows.length,
    watchedMatched,
    watchlistTotal: watchlistMovies.length + watchlistShows.length,
    watchlistMatched,
  };
}

/* ───────────────────────── Scrobble ───────────────────────── */

function scrobblePayload(item: MediaItem, progressPercent: number, episode?: EpisodeItem | null): Record<string, unknown> {
  const progress = Math.max(0, Math.min(100, Number.isFinite(progressPercent) ? progressPercent : 0));
  const tmdbId = currentTmdbId(item);
  const year = parseInt(item.year ?? '', 10) || undefined;
  const title = item.originalTitle || item.title;
  const ids = tmdbId ? {tmdb: tmdbId} : undefined;

  if (item.mediaType === 'series' && episode && episode.season > 0 && episode.episode > 0) {
    return {
      show: {title, ...(year ? {year} : {}), ...(ids ? {ids} : {})},
      episode: {season: episode.season, number: episode.episode},
      progress,
    };
  }
  return {
    movie: {title, ...(year ? {year} : {}), ...(ids ? {ids} : {})},
    progress,
  };
}

async function sendScrobble(
  endpoint: 'start' | 'pause' | 'stop',
  item: MediaItem,
  progressPercent: number,
  episode?: EpisodeItem | null,
): Promise<boolean> {
  try {
    const res = await traktFetch(`/scrobble/${endpoint}`, {
      method: 'POST',
      body: JSON.stringify(scrobblePayload(item, progressPercent, episode)),
    });
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export interface Scrobbler {
  /** Oynatıcı durumu; yalnızca oynuyor/duraklatıldı değişince istek gider. */
  update(isPlaying: boolean, position: number, duration: number): void;
  /** Oynatıcı kapandı ya da içerik bitti. Trakt %80 ve üstünü "izlendi" sayar. */
  stop(position: number, duration: number): void;
}

/** Bir film ya da bölümün oynatma oturumu. Kullanıcı göndermeyi açmadıysa hiçbir istek atmaz. */
export function createScrobbler(item: MediaItem, episode: EpisodeItem | null): Scrobbler {
  let sent: 'start' | 'pause' | null = null;
  // İstekler sırayla gider: geç biten bir "start", ardından gelen "stop"un üstüne yazmasın.
  let queue: Promise<unknown> = Promise.resolve();
  const send = (endpoint: 'start' | 'pause' | 'stop', position: number, duration: number) => {
    queue = queue.then(() => sendScrobble(endpoint, item, (position / duration) * 100, episode));
  };
  const isOn = (duration: number) => snapshot.scrobble && snapshot.connected && Number.isFinite(duration) && duration > 0;
  return {
    update(isPlaying, position, duration) {
      const state = isPlaying ? 'start' : 'pause';
      if (sent === state || (!isPlaying && sent === null) || !isOn(duration)) return;
      sent = state;
      send(state, position, duration);
    },
    stop(position, duration) {
      if (sent === null || !isOn(duration)) return;
      sent = null;
      send('stop', position, duration);
    },
  };
}
