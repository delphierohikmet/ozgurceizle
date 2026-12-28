/**
 * Arayüz metinleri: Türkçe metin kodda olduğu yerde durur, İngilizcesi
 * `i18n.en.ts` sözlüğünden gelir. Karşılığı olmayan metin Türkçe kalır.
 *
 *   tx('{0} yeni bölüm', count)
 *
 * Sözlük yalnız İngilizce seçiliyse, uygulama modüllerinden önce yüklenir
 * (boot.ts); bu yüzden modül düzeyindeki sabitlerde de kullanılabilir.
 * Dil değişince sayfa yenilenir. Bu dosya hiçbir uygulama modülünü içe aktarmaz.
 */
export type Dictionary = Readonly<Record<string, string>>;
type Arg = string | number | null | undefined;

let dictionary: Dictionary | null = null;
let backendTexts: Dictionary = {};
let backendPatterns: Array<[RegExp, string]> | null = null;

export function setDictionary(next: Dictionary | null, backend: Dictionary = {}) {
  dictionary = next;
  backendTexts = backend;
  backendPatterns = null;
}

/** `{0}` yerine değer; İngilizcede `{0|title|titles}` sayıya göre tekil ya da çoğul. */
const SLOT = /\{(\d+)(?:\|([^|}]*)\|([^}]*))?\}/g;

export function tx(text: string, ...args: Arg[]): string {
  const template = dictionary?.[text] ?? text;
  if (args.length === 0) return template;
  return template.replace(SLOT, (_, index: string, one?: string, many?: string) => {
    const value = args[Number(index)];
    if (one !== undefined) return (Number(value) === 1 ? one : many) ?? '';
    return String(value ?? '');
  });
}

/** Arka uçtan gelen hazır (değerleri yerine konmuş) hata metni; bilinmeyen metin olduğu gibi kalır. */
export function backendText(text: string): string {
  if (!dictionary) return text;
  const exact = backendTexts[text];
  if (exact !== undefined) return exact;
  backendPatterns ??= Object.entries(backendTexts)
    .filter(([source]) => source.includes('{0}'))
    .map(([source, target]) => [
      new RegExp(`^${source.split(/\{\d+\}/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*)')}$`, 's'),
      target,
    ]);
  for (const [pattern, target] of backendPatterns) {
    const match = pattern.exec(text);
    if (match) return target.replace(SLOT, (_, index: string) => backendText(match[Number(index) + 1] ?? ''));
  }
  return text;
}

/** Tarih, saat ve sayı biçimi için yerel ayar. */
export function uiLocale(): string {
  return dictionary ? 'en-GB' : 'tr-TR';
}
