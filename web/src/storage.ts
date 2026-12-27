/**
 * localStorage'a yazma. Tarayıcı deposu yaklaşık 5 MB; yeniden indirilebilen
 * önbellekler (jenerik izleri, tür bilgisi, afiş adresleri) burayı doldurursa
 * izleme geçmişi ve listeler sessizce kaydedilemez olur. Yer kalmayınca önce
 * bu önbellekler sırayla silinir, sonra yazma yeniden denenir.
 *
 * Bu dosya hiçbir uygulama modülünü içe aktarmaz (profiles.ts de kullanır).
 */

/** Kaybı sorun olmayan kayıtlar; en az değerlisi başta. Kendileri yer açtırmaz. */
export const DISPOSABLE_KEYS = [
  'ozgurceizle.introPrints.v1',
  'ozgurceizle.catalogCache.v1',
  'ozgurceizle.avatarCache.v1',
  'ozgurceizle:tmdb-artwork:v3',
  'ozgurceizle.meta.v2',
  'ozgurceizle.errorLog.v1',
];

/** Yazar; yer yoksa önbellekleri silip yeniden dener. Yazılamadıysa `false`. */
export function saveLocal(key: string, value: string): boolean {
  const canEvict = !DISPOSABLE_KEYS.includes(key);
  for (const victim of [null, ...(canEvict ? DISPOSABLE_KEYS : [])]) {
    try {
      if (victim !== null) {
        if (window.localStorage.getItem(victim) === null) continue;
        window.localStorage.removeItem(victim);
      }
      window.localStorage.setItem(key, value);
      return true;
    } catch {
      /* kota (sıradaki önbelleği dene) ya da depo kapalı */
    }
  }
  return false;
}

type Shape = 'object' | 'array' | 'string' | 'number';

function hasShape(value: unknown, shape: Shape): boolean {
  if (shape === 'array') return Array.isArray(value);
  if (shape === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  return typeof value === shape;
}

/** `value` içindeki, `shape`e uyan kayıtlar; `value` nesne değilse boş nesne. */
export function recordOf<T>(value: unknown, shape: Shape, isValid: (value: T) => boolean = () => true): Record<string, T> {
  if (!hasShape(value, 'object')) return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, T>).filter(([, entry]) => hasShape(entry, shape) && isValid(entry)),
  );
}

/**
 * Kayıttaki `anahtar → değer` nesnesini okur; uymayan değerler atılır. Bozuk ya da
 * başka türden bir kayıt boş nesne verir: uygulama her durumda açılır.
 */
export function parseRecord<T>(raw: string | null, shape: Shape, isValid?: (value: T) => boolean): Record<string, T> {
  try {
    return recordOf(JSON.parse(raw || '{}'), shape, isValid);
  } catch {
    return {};
  }
}
