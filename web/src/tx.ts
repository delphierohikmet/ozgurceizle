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

export function setDictionary(next: Dictionary | null) {
  dictionary = next;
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

/** Tarih, saat ve sayı biçimi için yerel ayar. */
export function uiLocale(): string {
  return dictionary ? 'en-GB' : 'tr-TR';
}
