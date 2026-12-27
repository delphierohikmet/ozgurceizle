/**
 * Cihazlar arası taşıma ve yedek: izleme geçmişi, listeler, takip edilen diziler ve
 * kişiler, beğeniler, izleme istatistikleri, dizi başına ses tercihi ile jenerik
 * işaretleri ve favori kanallar tek bir pakette gider. Alan cihazda mevcut verilerin
 * üstüne yazılmaz, birleştirilir; aynı paketi iki kez almak bir şeyi değiştirmez.
 * Ardından sayfa yenilenir.
 */
import {invoke} from '@tauri-apps/api/core';

import {historyKey} from './history';
import type {HistoryEntry, Progress} from './history';
import {scopedKey} from './profiles';
import {saveLocal} from './storage';
import type {StatsStore} from './stats';
import {tx} from './tx';

const KEYS = {
  history: 'ozgurceizle.history.v1',
  lists: 'ozgurceizle.lists.v1',
  follow: 'ozgurceizle.follow.v1',
  favorites: 'ozgurceizle.liveFavorites',
  tastes: 'ozgurceizle.tastes.v1',
  people: 'ozgurceizle.people.v1',
  stats: 'ozgurceizle.stats.v1',
  audioPref: 'ozgurceizle.audioPref.v1',
  intros: 'ozgurceizle.intros.v1',
} as const;
type Part = keyof typeof KEYS;

const FORMAT = 'ozgurceizle-transfer';

interface Packet {
  format: typeof FORMAT;
  version: 1;
  createdAt: number;
  data: Partial<Record<Part, unknown>>;
}

function read(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(scopedKey(key));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function buildPacket(): string {
  const data: Packet['data'] = {};
  for (const [name, key] of Object.entries(KEYS) as [Part, string][]) {
    const value = read(key);
    if (value !== null) data[name] = value;
  }
  const packet: Packet = {format: FORMAT, version: 1, createdAt: Date.now(), data};
  return JSON.stringify(packet);
}

/** Nesne değilse boş kayıt: paket başka bir cihazdan gelir, biçimine güvenilmez. */
function record<T>(value: unknown): Record<string, T> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, T>).filter(([, v]) => v !== null && v !== undefined));
}

/** Aynı anahtarda `time` değeri büyük olan kalır. */
function newest<T>(mine: Record<string, T>, theirs: Record<string, T>, time: (value: T) => number | undefined): Record<string, T> {
  const out = {...mine};
  for (const [key, value] of Object.entries(theirs)) {
    if (out[key] === undefined || (time(value) ?? 0) > (time(out[key]) ?? 0)) out[key] = value;
  }
  return out;
}

/**
 * Bir içeriğin kaydı iki cihazda da varsa yenisi kalır, bölümler ise tek tek birleşir:
 * telefonda 1-5. bölümü, televizyonda 6. bölümü izleyen altısını da izlemiş görünür.
 */
function mergeHistory(mine: unknown, theirs: unknown): Record<string, HistoryEntry> {
  const out: Record<string, HistoryEntry> = {};
  for (const entry of [...Object.values(record<HistoryEntry>(mine)), ...Object.values(record<HistoryEntry>(theirs))]) {
    if (!entry.item?.title) continue;
    const key = historyKey(entry.item);
    const known = out[key];
    const newer = known && (known.updatedAt ?? 0) >= (entry.updatedAt ?? 0) ? known : entry;
    const episodes = newest<Progress>(record(known?.episodes), record(entry.episodes), p => p.updatedAt);
    out[key] = {...newer, key, episodes};
  }
  return out;
}

interface ListLike {
  id: string;
  name: string;
  createdAt: number;
  entries: {key: string; addedAt: number}[];
}

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase('tr-TR') === b.trim().toLocaleLowerCase('tr-TR');

function validLists(value: unknown): ListLike[] {
  if (!Array.isArray(value)) return [];
  return (value as Partial<ListLike>[]).filter(
    (l): l is ListLike => typeof l?.id === 'string' && typeof l.name === 'string' && Array.isArray(l.entries),
  );
}

function mergeLists(mine: unknown, theirs: unknown): ListLike[] {
  const out = validLists(mine).map(l => ({...l, entries: [...l.entries]}));
  for (const list of validLists(theirs)) {
    // Same list (same id, e.g. "Sonra izle", or same name): add the missing titles.
    const target = out.find(l => l.id === list.id) ?? out.find(l => sameName(l.name, list.name));
    if (!target) {
      out.push(list);
      continue;
    }
    for (const entry of list.entries) {
      if (!target.entries.some(e => e.key === entry.key)) target.entries.push(entry);
    }
    target.entries.sort((x, y) => y.addedAt - x.addedAt);
  }
  return out;
}

/** Aynı gün iki yerde de varsa büyük olan kalır; toplansaydı yedeği geri yüklemek süreyi ikiye katlardı. */
function mergeStats(mine: unknown, theirs: unknown): StatsStore {
  const a = record<Record<string, never>>(mine);
  const b = record<Record<string, never>>(theirs);
  const days = {...record<StatsStore['days'][string]>(a.days)};
  for (const [day, totals] of Object.entries(record<StatsStore['days'][string]>(b.days))) {
    const own = days[day];
    days[day] = {
      movie: Math.max(own?.movie ?? 0, totals.movie ?? 0),
      series: Math.max(own?.series ?? 0, totals.series ?? 0),
      live: Math.max(own?.live ?? 0, totals.live ?? 0),
    };
  }
  return {days, titles: newest(record<StatsStore['titles'][string]>(a.titles), record(b.titles), t => t.seconds)};
}

interface PersonLike {
  known?: string[];
  checkedAt?: number;
}

function mergePeople(mine: unknown, theirs: unknown): Record<string, PersonLike> {
  const a = record<PersonLike>(mine);
  const b = record<PersonLike>(theirs);
  const out = newest(a, b, p => p.checkedAt);
  // İki cihazda haber verilmiş yapımlar birleşir; yoksa aynı yapım yeniden bildirilirdi.
  for (const id of Object.keys(out)) out[id] = {...out[id], known: [...new Set([...(a[id]?.known ?? []), ...(b[id]?.known ?? [])])]};
  return out;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);

/** Bir parçanın bu cihazdaki ve gelen değerini birleştirir. */
const MERGE: Record<Part, (mine: unknown, theirs: unknown) => unknown> = {
  history: mergeHistory,
  lists: mergeLists,
  follow: (a, b) => newest(record<{checkedAt?: number}>(a), record(b), f => f.checkedAt),
  favorites: (a, b) => [...new Set([...strings(a), ...strings(b)])],
  tastes: (a, b) => newest(record<{at?: number}>(a), record(b), t => t.at),
  people: mergePeople,
  stats: mergeStats,
  // Zaman bilgisi olmayan tercihlerde bu cihazdaki kalır, eksikler gelir.
  audioPref: (a, b) => ({...record(b), ...record(a)}),
  intros: (a, b) => ({...record(b), ...record(a)}),
};

/** Merges a received packet into this device and returns what came in. Throws on a foreign packet. */
export function applyPacket(raw: string): {titles: number; lists: number} {
  let packet: Partial<Packet> | null = null;
  try {
    packet = JSON.parse(raw) as Partial<Packet> | null;
  } catch {
    /* aşağıda anlaşılır bir hata verilir */
  }
  if (packet?.format !== FORMAT || !packet.data || typeof packet.data !== 'object') {
    throw new Error(tx('Bu bir Özgürce İzle aktarımı değil'));
  }
  const {data} = packet;
  // Önce hepsi birleştirilir, sonra yazılır: bozuk bir parça yarım aktarım bırakmasın.
  const merged = (Object.keys(KEYS) as Part[])
    .filter(part => data[part] !== undefined && data[part] !== null)
    .map(part => [KEYS[part], JSON.stringify(MERGE[part](read(KEYS[part]), data[part]))] as const);
  for (const [key, value] of merged) {
    if (!saveLocal(scopedKey(key), value)) throw new Error(tx('Bu cihazda yer kalmadı'));
  }
  return {
    titles: Object.keys(record(data.history)).length,
    lists: validLists(data.lists).length,
  };
}

/** Saves a backup file to Downloads; returns where it went. */
export function saveBackupFile(): Promise<string> {
  const day = new Date().toISOString().slice(0, 10);
  return invoke<string>('save_backup', {name: `ozgurceizle-yedek-${day}.json`, contents: buildPacket()});
}

export const transferApi = {
  receiveStart: () => invoke<{code: string; address: string}>('transfer_receive_start'),
  receivePoll: () => invoke<string | null>('transfer_receive_poll'),
  receiveStop: () => invoke<void>('transfer_receive_stop'),
  send: (code: string) => invoke<void>('transfer_send', {code, payload: buildPacket()}),
};
