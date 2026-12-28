/**
 * Çevrimdışı katalog: son başarılı ana sayfa listesi yerelde tutulur;
 * internet yokken (ya da hiçbir site yanıt vermezken) o gösterilir.
 * Yer kaplamasın diye bölüm listeleri ve uzun açıklamalar atılır.
 */
import type {MediaItem} from './api';

const KEY = 'ozgurceizle.catalogCache.v1';
const MAX_ITEMS = 600;

export function saveCatalog(list: MediaItem[]) {
  if (list.length === 0) return;
  const slim = list.slice(0, MAX_ITEMS).map(i => ({...i, episodes: [], description: i.description?.slice(0, 200) ?? null}));
  try {
    window.localStorage.setItem(KEY, JSON.stringify({savedAt: Date.now(), items: slim}));
  } catch {
    /* kota dolu: önbelleksiz devam */
  }
}

export function cachedCatalog(): {savedAt: number; items: MediaItem[]} | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as {savedAt: number; items: MediaItem[]};
    const items = Array.isArray(data?.items) ? data.items.filter(i => typeof i?.title === 'string' && typeof i.url === 'string') : [];
    return items.length > 0 ? {savedAt: data.savedAt, items} : null;
  } catch {
    return null;
  }
}
