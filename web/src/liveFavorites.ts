/** Favori canlı kanallar (kanal kimlikleri), cihazda saklanır. */
import {useSyncExternalStore} from 'react';

import {readStorage, writeStorage} from './player/playerUtils';

const STORAGE_KEY = 'ozgurceizle.liveFavorites';

let ids: string[] = readStorage<string[]>(
  STORAGE_KEY,
  raw => {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined;
  },
  [],
);
const listeners = new Set<() => void>();

export function toggleFavorite(id: string) {
  ids = ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
  writeStorage(STORAGE_KEY, JSON.stringify(ids));
  listeners.forEach(fn => fn());
}

export function useFavoriteIds(): string[] {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => ids,
  );
}

/**
 * Favoriyi bir sola (−1) ya da sağa (+1) taşır: kendi sıralaman. `shown`: ekranda
 * görünen favoriler, sırayla. Listesi kapalı kanallar atlanır; yoksa düğme
 * görünmeyen bir kanalla yer değiştirip hiçbir şey yapmamış gibi olurdu.
 */
export function moveFavorite(id: string, delta: -1 | 1, shown: string[]) {
  const neighbor = shown[shown.indexOf(id) + delta];
  if (!shown.includes(id) || neighbor === undefined) return;
  const next = ids.filter(x => x !== id);
  const at = next.indexOf(neighbor);
  if (at < 0) return;
  next.splice(delta < 0 ? at : at + 1, 0, id);
  ids = next;
  writeStorage(STORAGE_KEY, JSON.stringify(ids));
  listeners.forEach(fn => fn());
}
