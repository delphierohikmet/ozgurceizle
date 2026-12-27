/**
 * "Girişi atla": dizi başına jenerik başlangıcı ve bitişi (saniye). Kullanıcı
 * bir bölümde işaretler, aynı dizinin diğer bölümlerinde düğme çıkar.
 */
import {scopedKey} from './profiles';
import {parseRecord, saveLocal} from './storage';

const KEY = 'ozgurceizle.intros.v1';

export interface IntroMark {
  start: number;
  end: number;
}

function load(): Record<string, Partial<IntroMark>> {
  return parseRecord(window.localStorage.getItem(scopedKey(KEY)), 'object');
}

function save(map: Record<string, Partial<IntroMark>>) {
  saveLocal(scopedKey(KEY), JSON.stringify(map));
}

/** Tamamlanmış (başı ve sonu belli, en az 5 sn) işaret; yoksa null. */
export function introFor(seriesUrl: string): IntroMark | null {
  const m = load()[seriesUrl];
  if (m?.start === undefined || m.end === undefined || m.end - m.start < 5) return null;
  return {start: m.start, end: m.end};
}

export function markIntro(seriesUrl: string, part: 'start' | 'end', seconds: number) {
  const map = load();
  map[seriesUrl] = {...map[seriesUrl], [part]: Math.max(0, Math.round(seconds))};
  save(map);
}

export function clearIntro(seriesUrl: string) {
  const map = load();
  delete map[seriesUrl];
  save(map);
}
