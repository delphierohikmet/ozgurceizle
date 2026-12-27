/** Oynatıcıların ortak, React'tan bağımsız yardımcıları. */
import {scopedKey} from '../profiles';
import {tx, uiLocale} from '../tx';

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export type PlaybackRate = (typeof PLAYBACK_RATES)[number];

/** Çift dokunma ve J/L ile sarma adımı (saniye). */
export const SEEK_STEP = 10;
/** Ok tuşlarıyla sarma adımı (saniye). */
export const ARROW_SEEK_STEP = 5;
/** App'e `onTimeUpdate` en sık bu aralıkla bildirilir (ms). Tolerans 1.8 s olduğundan güvenli. */
export const TIME_REPORT_INTERVAL = 500;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export interface BufferProfile {
  /** Oynatılmış kısımdan bellekte tutulan saniye. */
  backSeconds: number;
  /** İleriye doğru her zaman doldurulan saniye. */
  aheadSeconds: number;
  /** Bayt sınırı izin verdikçe çıkılabilen en fazla saniye. */
  maxAheadSeconds: number;
  /** İleri tamponun bayt sınırı (MB). */
  megabytes: number;
}

/**
 * hls.js tamponu, cihaza göre. Tampon web görünümünün belleğinde durur:
 * 1080p bir yayında her saniye yaklaşık 1 MB eder. Az bellekli cihazda
 * (TV kutusu, zayıf telefon) küçük tutulur.
 */
export function bufferProfile(isLowMemory: boolean): BufferProfile {
  if (isLowMemory) return {backSeconds: 15, aheadSeconds: 40, maxAheadSeconds: 60, megabytes: 60};
  return {backSeconds: 30, aheadSeconds: 60, maxAheadSeconds: 120, megabytes: 100};
}

export function finiteOr(value: number | undefined | null, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 75 → "1:15", 3725 → "1:02:05". `src/lib/youtube.js` ile aynı çıktı. */
export function formatTime(seconds: number): string {
  if (!seconds || Number.isNaN(seconds) || !Number.isFinite(seconds)) return '0:00';
  const total = Math.max(0, seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = Math.floor(total % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Ekran okuyucu için: "1 dakika 15 saniye". */
export function spokenTime(seconds: number): string {
  const total = Math.max(0, Math.floor(finiteOr(seconds)));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h) parts.push(tx('{0} saat', h));
  if (m) parts.push(tx('{0} dakika', m));
  parts.push(tx('{0} saniye', s));
  return parts.join(' ');
}

/* -------------------------------------------------------------- WebVTT */

/**
 * Altyazı dosyasının metni. Eski Türkçe .srt dosyaları çoğunlukla UTF-8 değil
 * Windows-1254'tür; UTF-8 sanılırsa "ş, ğ, ı" yerine "�" görünür.
 */
export function decodeSubtitle(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1254').decode(bytes);
  }
}

export interface SubtitleCue { start: number; end: number; text: string }

function parseVttTime(value: string | undefined): number {
  if (!value) return Number.NaN;
  const parts = value.trim().replace(',', '.').split(':');
  if (parts.length === 3) {
    return Number.parseFloat(parts[0] ?? '') * 3600 + Number.parseFloat(parts[1] ?? '') * 60 + Number.parseFloat(parts[2] ?? '');
  }
  if (parts.length === 2) return Number.parseFloat(parts[0] ?? '') * 60 + Number.parseFloat(parts[1] ?? '');
  return Number.NaN;
}

const VTT_ENTITIES: Record<string, string> = {amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f', quot: '"', apos: "'"};

/** WebVTT metnindeki kaçışlar ("Tom &amp; Jerry"); altyazı düz metin çizildiği için burada çözülür. */
function decodeVttEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return VTT_ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : Number.parseInt(hex ?? '', 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Biçim etiketleri (`<i>`, SRT'den kalan `{\\an8}`) atılmış satır. */
function plainCueLine(line: string): string {
  return decodeVttEntities(line.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>|\{\\[^}]*\}/g, '')).trim();
}

export function parseWebVTT(vttText: string): SubtitleCue[] {
  const cues: SubtitleCue[] = [];
  const lines = String(vttText || '').replace(/\r\n|\r/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length && !(lines[i] ?? '').includes('-->')) i += 1;

  while (i < lines.length) {
    const line = (lines[i] ?? '').trim();
    if (line.includes('-->')) {
      const [startPart, endPart] = line.split('-->');
      const start = parseVttTime(startPart);
      const end = parseVttTime(endPart?.trim().split(' ')[0]);
      i += 1;
      const body: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim() !== '' && !(lines[i] ?? '').includes('-->')) {
        body.push(plainCueLine(lines[i] ?? ''));
        i += 1;
      }
      // Boş satırla ayrılmamış altyazıda sonraki satırın sıra numarası buraya karışır.
      if ((lines[i] ?? '').includes('-->')) {
        if (/^\d+$/.test(body[body.length - 1] ?? '')) body.pop();
        i -= 1;
      }
      const text = body.filter(Boolean).join('\n');
      if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
    }
    i += 1;
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** Üst üste binen satır aranırken geriye bakılan en fazla ipucu. */
const MAX_OVERLAP = 24;

/**
 * O anki altyazı; `cues` başlangıca göre sıralıdır (parseWebVTT). Başlamış son
 * ipucu ikili aramayla bulunur, ondan geriye hâlâ süren satırlar da eklenir:
 * iki kişi aynı anda konuşurken ikisi de görünür.
 */
export function cueAt(cues: SubtitleCue[], time: number): string {
  let low = 0;
  let high = cues.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((cues[mid]?.start ?? Infinity) <= time) low = mid + 1;
    else high = mid - 1;
  }
  const active: string[] = [];
  for (let i = high; i >= 0 && i > high - MAX_OVERLAP; i -= 1) {
    const cue = cues[i];
    // Aynı satırın iki kez yazıldığı dosyalar var; bir kez gösterilir.
    if (cue && time < cue.end && !active.includes(cue.text)) active.unshift(cue.text);
  }
  return active.join('\n');
}

/* ------------------------------------------------------------- etiketler */

const ISO_NAMES: Record<string, string> = {
  tr: 'Türkçe', en: 'İngilizce', de: 'Almanca', fr: 'Fransızca', es: 'İspanyolca',
  it: 'İtalyanca', pt: 'Portekizce', nl: 'Felemenkçe', ja: 'Japonca', pl: 'Lehçe',
  tur: 'Türkçe', eng: 'İngilizce', ger: 'Almanca', fre: 'Fransızca', spa: 'İspanyolca',
};

const LANGUAGES: Array<[string, string]> = [
  ['turkish', 'Türkçe'], ['türkçe', 'Türkçe'], ['english', 'İngilizce'], ['german', 'Almanca'],
  ['french', 'Fransızca'], ['spanish', 'İspanyolca'], ['italian', 'İtalyanca'],
  ['portuguese', 'Portekizce'], ['dutch', 'Felemenkçe'], ['greek', 'Yunanca'],
  ['japanese', 'Japonca'], ['polish', 'Lehçe'], ['ukrainian', 'Ukraynaca'],
  ['norwegian', 'Norveççe'], ['swedish', 'İsveççe'], ['finnish', 'Fince'],
  ['danish', 'Danca'], ['bulgarian', 'Bulgarca'], ['romanian', 'Rumence'],
  ['arabic', 'Arapça'], ['russian', 'Rusça'], ['chinese', 'Çince'],
  ['korean', 'Korece'], ['czech', 'Çekçe'], ['hungarian', 'Macarca'], ['hebrew', 'İbranice'],
];

/** "English [Forced]" → "İngilizce · Zorunlu"; "tr" → "Türkçe". */
export function languageLabel(value: string | undefined): string {
  const raw = String(value || '').trim();
  // Dil adları İngilizce gelir: Türkçe küçültme "Italian"ı "ıtalian" yapar, eşleşme kaçardı.
  const lower = raw.toLowerCase();
  const iso = ISO_NAMES[lower];
  if (iso) return tx(iso);
  const forced = lower.includes('forced');
  const match = LANGUAGES.find(([key]) => lower.includes(key));
  if (match) return `${tx(match[1])}${forced ? ` · ${tx('Zorunlu')}` : ''}`;
  if (lower.includes('original')) return tx('Orijinal dil');
  if (forced) return tx('Zorunlu altyazı');
  return raw || tx('Bilinmeyen');
}

export function rateLabel(rate: number): string {
  return rate === 1 ? 'Normal' : `${rate.toLocaleString(uiLocale())}×`;
}

/* ------------------------------------------------------------ yerel ayar */

export function readStorage<T>(key: string, parse: (raw: string) => T | undefined, fallback: T): T {
  try {
    // Kişisel veriler (geçmiş, listeler…) seçili profilin anahtarında durur.
    const raw = window.localStorage.getItem(scopedKey(key));
    if (raw == null) return fallback;
    return parse(raw) ?? fallback;
  } catch { return fallback; }
}

export function writeStorage(key: string, value: string): void {
  try { window.localStorage.setItem(scopedKey(key), value); } catch { /* gizli mod / kota */ }
}

/* --------------------------------------------------------- ortam tespiti */

/** Kullanıcı bir yazı alanında ya da başka bir kontrolde mi? Kısayollar o zaman çalışmaz. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as Element | null;
  return Boolean(element?.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="dialog"], [role="menu"], [role="listbox"]'));
}

/** iOS'ta genel tam ekran yerine yerel video tam ekranını kullanmalı mı? */
export function needsVideoElementFullscreen(video: HTMLVideoElement | null): boolean {
  if (!video || typeof navigator === 'undefined') return false;
  const webkitVideo = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return isIOS && typeof webkitVideo.webkitEnterFullscreen === 'function';
}
