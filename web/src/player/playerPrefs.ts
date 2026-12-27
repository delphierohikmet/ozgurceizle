/**
 * Oynatıcının kendiliğinden hatırladıkları: ses seviyesi ve altyazı seçimi.
 * Oynatıcı her bölümde ve kaynak değişiminde yeniden kurulur; bunlar olmadan
 * her seferinde ses ve altyazı baştan ayarlanırdı.
 */
import {audioKindOf} from '../audioPref';
import type {SubtitleTrack} from './player.types';
import {clamp, readStorage, writeStorage} from './playerUtils';

const VOLUME_KEY = 'ozgurceizle.playerVolume.v1';
const SUBTITLE_KEY = 'ozgurceizle.subtitlePref.v1';

/** Sessize alma yalnız bu oturumda hatırlanır; ertesi gün sessiz açılan film "bozuk" sanılıyor. */
let sessionMuted = false;

export function savedVolume(): {volume: number; muted: boolean} {
  const volume = readStorage(
    VOLUME_KEY,
    raw => {
      const value = Number(raw);
      return Number.isFinite(value) && value > 0 ? clamp(Math.round(value), 1, 100) : undefined;
    },
    100,
  );
  return {volume, muted: sessionMuted};
}

export function saveVolume(volume: number, muted: boolean): void {
  sessionMuted = muted;
  // %0'a çekmek sessize almaktır; açılınca dönülecek seviye olarak saklanmaz.
  if (volume > 0) writeStorage(VOLUME_KEY, String(Math.round(volume)));
}

/** Dublajda altyazıyı kapatan, altyazılı kaynakta da kapalı istemez: iki tür ayrı hatırlanır. */
type SubtitlePrefs = Partial<Record<'dub' | 'other', string>>;
const OFF = 'off';

const scopeOf = (sourceLabel: string | undefined) => (audioKindOf(sourceLabel ?? '') === 'Dublaj' ? 'dub' : 'other');
const isForced = (track: SubtitleTrack) => /zorunlu|forced/i.test(track.label ?? '');
const languageOf = (track: SubtitleTrack) => (track.language ?? '').toLowerCase().split('-')[0] ?? '';

function subtitlePrefs(): SubtitlePrefs {
  return readStorage<SubtitlePrefs>(
    SUBTITLE_KEY,
    raw => {
      const value: unknown = JSON.parse(raw);
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as SubtitlePrefs) : undefined;
    },
    {},
  );
}

/** Kullanıcının seçimi (`null` = kapattı). */
export function saveSubtitleChoice(sourceLabel: string | undefined, track: SubtitleTrack | null): void {
  const value = track ? languageOf(track) : OFF;
  if (!value) return;
  writeStorage(SUBTITLE_KEY, JSON.stringify({...subtitlePrefs(), [scopeOf(sourceLabel)]: value}));
}

/** Yayın açılırken seçili gelecek altyazının sırası; -1 kapalı. */
export function initialSubtitle(tracks: SubtitleTrack[], sourceLabel: string | undefined): number {
  const wanted = subtitlePrefs()[scopeOf(sourceLabel)];
  if (wanted === OFF) return -1;
  if (wanted) {
    const same = tracks.map((track, index) => ({track, index})).filter(({track}) => languageOf(track) === wanted);
    const found = same.find(({track}) => !isForced(track)) ?? same[0];
    if (found) return found.index;
  }
  return tracks.findIndex(track => track.default);
}
