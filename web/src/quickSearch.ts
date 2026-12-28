/**
 * Arama penceresindeki anlık katalog eşleşmesi. Yazım sırası ve ufak yazım
 * hataları sorun olmaz: "yuzuk efendsi" → "Yüzüklerin Efendisi".
 * Sıra: adı aynen o olan, adı onunla başlayan, sözcükleri tutan, içinde
 * geçen; hiçbiri yoksa (ya da azsa) yazım hatası payıyla tutanlar.
 */
import type {MediaItem} from './api';
import {fold} from './robot';

export interface QuickEntry {
  item: MediaItem;
  /** Katlanmış ad ve özgün ad, sözcüklerine ayrılmış. */
  names: Array<{text: string; words: string[]}>;
}

/** Noktalama boşluk sayılır; Latin dışı harfler korunur. */
const clean = (raw: string) => fold(raw).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

export function indexCatalog(catalog: MediaItem[]): QuickEntry[] {
  return catalog.map(item => ({
    item,
    names: [item.title, item.originalTitle ?? '']
      .map(clean)
      .filter(Boolean)
      .map(text => ({text, words: text.split(' ')})),
  }));
}

/** Kısa sözcükte hata payı yok: "lost" ile "last" karışmasın. */
function allowedTypos(word: string): number {
  return word.length >= 8 ? 2 : word.length >= 5 ? 1 : 0;
}

/**
 * `typed`, `word`ün kendisine ya da başına en çok `limit` hatayla denk mi?
 * Hata: eksik, fazla, yanlış harf ya da yan yana iki harfin yer değişmesi.
 */
export function isNearPrefix(typed: string, word: string, limit: number): boolean {
  if (word.startsWith(typed)) return true;
  // İlk harf çoğunlukla doğru yazılır; bu, ilgisiz eşleşmelerin çoğunu eler.
  if (limit === 0 || typed[0] !== word[0]) return false;
  const target = word.slice(0, typed.length + limit);
  let beforePrevious: number[] = [];
  let previous = Array.from({length: target.length + 1}, (_, i) => i);
  for (let i = 1; i <= typed.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= target.length; j++) {
      const same = typed[i - 1] === target[j - 1];
      let cost = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (same ? 0 : 1));
      if (i > 1 && j > 1 && typed[i - 1] === target[j - 2] && typed[i - 2] === target[j - 1]) {
        cost = Math.min(cost, beforePrevious[j - 2] + 1);
      }
      row.push(cost);
      best = Math.min(best, cost);
    }
    if (best > limit) return false;
    beforePrevious = previous;
    previous = row;
  }
  // Sözcüğün yalnız başı yazılmış olabilir: hedefin herhangi bir yerinde bitmesi yeter.
  return Math.min(...previous) <= limit;
}

/** Küçük olan önce gelir; eşleşme yoksa null. */
function rank(entry: QuickEntry, needle: string, words: string[], withTypos: boolean): number | null {
  let best: number | null = null;
  for (const name of entry.names) {
    let score: number | null = null;
    if (withTypos) {
      if (words.every(w => name.words.some(candidate => isNearPrefix(w, candidate, allowedTypos(w))))) score = 4;
    } else if (name.text === needle) score = 0;
    else if (name.text.startsWith(needle)) score = 1;
    else if (words.every(w => name.words.some(candidate => candidate.startsWith(w)))) score = 2;
    else if (name.text.includes(needle)) score = 3;
    if (score !== null && (best === null || score < best)) best = score;
  }
  return best;
}

export function quickSearch(index: QuickEntry[], query: string, limit = 6): MediaItem[] {
  const needle = clean(query);
  if (!needle) return [];
  const words = needle.split(' ');
  // Aynı derecedekiler katalogdaki (popülerlik) sırasını korur.
  const buckets: MediaItem[][] = [[], [], [], [], []];
  for (const entry of index) {
    const score = rank(entry, needle, words, false);
    if (score !== null) buckets[score].push(entry.item);
  }
  const found = buckets.flat().slice(0, limit);
  if (found.length >= limit || !words.some(w => allowedTypos(w) > 0)) return found;
  const seen = new Set(found);
  for (const entry of index) {
    if (found.length >= limit) break;
    if (!seen.has(entry.item) && rank(entry, needle, words, true) !== null) found.push(entry.item);
  }
  return found;
}
