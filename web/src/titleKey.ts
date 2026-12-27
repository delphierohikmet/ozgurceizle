/** Aynı başlıklar her raf ve süzgeçte yeniden sorulur; binlerce içerikte hesap belirgin sürer. */
const cache = new Map<string, string>();
const CACHE_LIMIT = 50_000;

/**
 * Başlıkları karşılaştırılabilir hale getirir: küçük harf, aksansız, noktalamasız.
 * Geçmiş, listeler, TMDB eşleşmesi ve içe aktarma aynı kuralı kullanır.
 *
 * Latin alfabesindeki başlıkta yalnızca a-z ve 0-9 kalır. Başlıkta başka bir alfabe
 * varsa (기생충, 千と千尋の神隠し, Сталкер) harfler korunur: atılsalardı bütün bu
 * başlıklar boş metne dönüp birbirinin aynısı sayılırdı.
 * Yalnızca simgelerden oluşan başlık ("$") olduğu gibi kalır; sonuç hiçbir başlıkta boş değildir.
 */
export function titleKey(text: string | null | undefined): string {
  const raw = text ?? '';
  const known = cache.get(raw);
  if (known !== undefined) return known;
  if (cache.size >= CACHE_LIMIT) cache.clear();
  const key = computeKey(raw);
  cache.set(raw, key);
  return key;
}

function computeKey(raw: string): string {
  const folded = raw
    .toLocaleLowerCase('tr-TR')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC');
  const hasOtherScript = /\p{L}/u.test(folded.replace(/\p{Script=Latin}/gu, ''));
  return folded.replace(hasOtherScript ? /[^\p{L}\p{M}\p{N}]+/gu : /[^a-z0-9]+/g, ' ').trim() || folded.trim();
}
