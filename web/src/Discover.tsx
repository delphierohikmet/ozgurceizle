import {Fragment, memo, startTransition, useEffect, useMemo, useState} from 'react';
import {Card} from '@astryxdesign/core/Card';
import {Rail} from './Rail';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Center} from '@astryxdesign/core/Center';
import {Spinner} from '@astryxdesign/core/Spinner';

import type {MediaItem} from './api';
import {BackdropCard, MediaGrid, Top10Card} from './MediaGrid';
import {HoverPreviewProvider} from './HoverPreview';
import {useBillboardShell} from './billboard';
import {FeaturedHero} from './FeaturedHero';
import {ratingOf, seededShuffle, todaySeed, yearOf} from './robot';
import {continueEpisode, forgetEntry, historyKey, remainingLabel, useContinueWatching, useFinishedEntries} from './history';
import {listItems, removeFromList, useLists} from './lists';
import {metaOf, useGenreGroups, useMetaVersion} from './meta';
import {isLocal} from './local';
import cardStyles from './card.module.css';
import {useTmdbLookupVersion} from './artwork';
import {useSettings} from './settings';
import {useNewEpisodeSeries} from './follow';
import {useForYou} from './tastes';
import {YOUTUBE_PROVIDER} from './youtube';
import {tx} from './tx';

const RAIL_SIZE = 16;

export interface Rail {
  id: string;
  title: string;
  items: MediaItem[];
  /** Sidebar section the "Tümü" button jumps to. */
  target?: RailTarget;
  /** Per-card caption by item URL (replaces the year/type line). */
  captions?: Record<string, string>;
  /** "Devam et": kalınan bölüm (kartta o bölümün görseli gösterilir). */
  episodes?: Record<string, {season: number; episode: number}>;
  /** Kişisel şeritlerde "Düzenle" ile kartın altında "Kaldır" çıkar. */
  onRemove?: (item: MediaItem) => void;
  removeLabel?: string;
}

/** Followed series that got new episodes since the user last opened them. */
export function useNewEpisodesRail(catalog: MediaItem[]): Rail | null {
  const series = useNewEpisodeSeries(catalog);
  return useMemo(() => {
    if (series.length === 0) return null;
    const captions: Record<string, string> = {};
    for (const s of series) {
      const last = s.latest ? tx(' • son: {0}x{1}', s.latest.season, String(s.latest.episode).padStart(2, '0')) : '';
      captions[s.item.url] = tx('{0} yeni bölüm{1}', s.count, last);
    }
    return {
      id: 'new-episodes',
      title: tx('Yeni bölümler'),
      items: series.map(s => s.item),
      captions,
    };
  }, [series]);
}

/** One rail per genre with enough titles (filled in as the background crawl reads pages). */
export function useGenreRails(catalog: MediaItem[]): Rail[] {
  const groups = useGenreGroups(catalog);
  return useMemo(
    () =>
      groups
        .slice()
        .sort((a, b) => b.items.length - a.items.length)
        .slice(0, 10)
        .map(g => ({
          id: `genre-${g.genre}`,
          title: tx(g.genre),
          items: seededShuffle(g.items, todaySeed()).slice(0, RAIL_SIZE),
        })),
    [groups],
  );
}

/** "Devam et" rail from the watch history; null when there is nothing to resume. */
export function useContinueRail(catalog: MediaItem[]): Rail | null {
  const entries = useContinueWatching(catalog);
  return useMemo(() => {
    if (entries.length === 0) return null;
    const captions: Record<string, string> = {};
    const episodes: Record<string, {season: number; episode: number}> = {};
    for (const entry of entries) {
      const next = continueEpisode(entry);
      if (next) episodes[entry.item.url] = {season: next.episode.season, episode: next.episode.episode};
      const progress = next ? next.progress : entry;
      const left = progress && !progress.finished ? remainingLabel(progress) : null;
      const episode = next ? `${next.episode.season}x${String(next.episode.episode).padStart(2, '0')}` : null;
      captions[entry.item.url] =
        next && !left ? tx('Sıradaki: {0}', episode) : [episode, left].filter(Boolean).join(' • ') || tx('Devam et');
    }
    return {
      id: 'continue',
      title: tx('Kaldığın yerden devam et'),
      items: entries.slice(0, RAIL_SIZE).map(e => e.item),
      captions,
      episodes,
      onRemove: (item: MediaItem) => forgetEntry(historyKey(item)),
      removeLabel: tx('Listeden kaldır'),
    };
  }, [entries]);
}

interface DiscoverProps {
  items: MediaItem[];
  isLoading: boolean;
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
  /** Vitrindeki Oynat düğmesi; verilmezse onOpen. */
  onPlay?: (item: MediaItem) => void;
  onRetry: () => void;
  onShowAll: (target: RailTarget) => void;
}

const AWARD_PATTERN = /\b(oscar|akademi ödül|altın palmiye|palme d'or|cannes|emmy|bafta|altın küre|golden globe|venedik|berlinale|ödüllü|award)\b/i;

function isAwardedOrMasterpiece(item: MediaItem): boolean {
  const score = ratingOf(item);
  if (score >= 8) return true;
  if (score < 7.5) return false;
  const text = `${item.description ?? ''} ${metaOf(item)?.description ?? ''}`;
  return AWARD_PATTERN.test(text);
}

const ARCHIVE_PROVIDER_PATTERN = /\b(nasa|belgesel|archive|legal)\b/i;

export function isArchiveItem(item: MediaItem): boolean {
  return ARCHIVE_PROVIDER_PATTERN.test(`${item.providerId} ${item.providerName} ${item.url}`);
}

/**
 * Vitrine ve "popüler" şeridine girmeyen yan kataloglar: arşiv klipleri ve resmî YouTube
 * kanalları. YouTube filmleri arşiv sayılmaz; Filmler bölümünde kalır.
 */
function isSideCatalogItem(item: MediaItem): boolean {
  return isArchiveItem(item) || item.providerId === YOUTUBE_PROVIDER;
}

export type RailTarget = 'movie' | 'series' | 'anime' | 'all';

const ANIME_PROVIDERS = new Set(['tranimeizle', 'anizm', 'animeizle']);

/** Anime: from an anime site, or tagged so by its metadata. */
export function isAnime(item: MediaItem): boolean {
  if (ANIME_PROVIDERS.has(item.providerId)) return true;
  if (item.alternateMatches.some(m => ANIME_PROVIDERS.has(m.providerId))) return true;
  return (metaOf(item)?.genres ?? []).some(g => /^anime$/i.test(g));
}

/** Found only on anime sites: kept to the Anime section, out of the general rails. */
export function isAnimeOnly(item: MediaItem): boolean {
  return ANIME_PROVIDERS.has(item.providerId) && item.alternateMatches.every(m => ANIME_PROVIDERS.has(m.providerId));
}

export function isDocumentaryOrArchive(item: MediaItem): boolean {
  if (isArchiveItem(item)) return true;
  const genres = metaOf(item)?.genres ?? [];
  return genres.some(g => /belgesel|documentary/i.test(g));
}

function popularityScore(item: MediaItem, currentYear: number): number {
  let score = isSideCatalogItem(item) ? 0 : 1000;
  const altCount = item.alternateMatches?.length ?? 0;
  if (altCount > 0) score += altCount * 160;
  const rating = ratingOf(item);
  if (rating > 0) score += rating * 18;
  const year = yearOf(item);
  if (year >= currentYear - 1) score += 80;
  else if (year >= currentYear - 3) score += 45;
  if (item.poster) score += 40;
  if (item.description) score += 15;
  return score;
}

/** Curated rails built from the merged popular catalog (shared with the TV layout). */
export function buildRails(items: MediaItem[]): Rail[] {
  {
    const currentYear = new Date().getFullYear();
    const general = items.filter(i => !isAnimeOnly(i));
    const mainCatalog = general.some(i => !isSideCatalogItem(i)) ? general.filter(i => !isSideCatalogItem(i)) : general;
    const anime = items.filter(isAnime);
    // Puanlar bir kez hesaplanır: sıralama karşılaştırıcısında her çağrıda
    // yeniden hesaplamak büyük katalogda n·log n kez meta/puan okuyordu.
    const scores = new Map(mainCatalog.map(i => [i, popularityScore(i, currentYear)]));
    const popularSorted = mainCatalog
      .slice()
      .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
    const movies = mainCatalog.filter(i => i.mediaType === 'movie');
    const series = mainCatalog.filter(i => i.mediaType === 'series');
    const list: Rail[] = [
      {
        id: 'popular',
        title: tx('Popüler içerikler'),
        items: popularSorted.slice(0, RAIL_SIZE),
      },
      {
        id: 'pick',
        title: tx('Robotun bugünkü seçimi'),
        items: seededShuffle(mainCatalog, todaySeed()).slice(0, RAIL_SIZE),
      },
      {
        id: 'new',
        title: tx('Yeni çıkanlar'),
        items: mainCatalog.filter(i => yearOf(i) >= currentYear - 1).slice(0, RAIL_SIZE),
      },
      {
        id: 'top',
        title: tx('Yüksek puanlılar'),
        items: mainCatalog.filter(i => ratingOf(i) >= 7).sort((a, b) => ratingOf(b) - ratingOf(a)).slice(0, RAIL_SIZE),
      },
      {
        id: 'multi',
        title: tx('Dublaj ve altyazı seçenekli'),
        items: items
          .filter(i => i.alternateMatches.length > 0)
          .sort((a, b) => b.alternateMatches.length - a.alternateMatches.length)
          .slice(0, RAIL_SIZE),
      },
      {id: 'series', title: tx('Popüler diziler'), items: series.slice(0, RAIL_SIZE), target: 'series'},
      {id: 'movies', title: tx('Popüler filmler'), items: movies.slice(0, RAIL_SIZE), target: 'movie'},
      {id: 'anime', title: 'Anime', items: anime.slice(0, RAIL_SIZE), target: 'anime'},
      // Hazır listeler: puan, ödül, yıl ve (sitelerin sayfalarından okunan) süreye göre.
      {
        id: 'masterpieces',
        title: tx('Ödüllü & Başyapıtlar'),
        items: items
          .filter(isAwardedOrMasterpiece)
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
      {
        id: 'classics',
        title: tx('Klasikler'),
        items: items
          .filter(i => yearOf(i) > 0 && yearOf(i) < 1990 && ratingOf(i) >= 7)
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
      {
        id: 'local',
        title: tx('Türk sineması ve dizileri'),
        items: items
          .filter(i => isLocal(i) && ratingOf(i) >= 6)
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
      {
        id: 'short',
        title: tx('Kısa filmler'),
        items: movies
          .filter(i => {
            const minutes = metaOf(i)?.durationMin ?? null;
            return minutes !== null && minutes > 0 && minutes <= 90;
          })
          .sort((a, b) => ratingOf(b) - ratingOf(a))
          .slice(0, RAIL_SIZE),
      },
    ];
    // Hazır listeler en az birkaç içerik bulunca gösterilir.
    const curated = new Set(['masterpieces', 'classics', 'local', 'short']);
    return list.filter(r => r.items.length >= (curated.has(r.id) ? 4 : 1));
  }
}

/** Son kurulan katalog rafları: ana sayfaya dönünce aynı katalog için yeniden hesaplanmaz. */
let lastRails: {items: MediaItem[]; version: string; rails: Rail[]} | null = null;

function cachedRails(items: MediaItem[], version: string): Rail[] {
  if (lastRails?.items !== items || lastRails.version !== version) lastRails = {items, version, rails: buildRails(items)};
  return lastRails.rails;
}

/** İlk çizimde ekrana sığan raf sayısı; kalanlar hemen ardından, dokunuşları bekletmeden eklenir. */
const FIRST_RAILS = 3;

export const Discover = memo(function Discover({items, isLoading, busyUrl, onOpen, onPlay, onRetry, onShowAll}: DiscoverProps) {
  const continueRail = useContinueRail(items);
  const newEpisodesRail = useNewEpisodesRail(items);
  const [railsRef, CARD_WIDTH] = useRowCardWidth();
  // Süreler okundukça "Kısa filmler" dolar.
  const metaVersion = useMetaVersion();
  // Yerli bilgisi TMDB'den de gelir; eşleşmeler tamamlandıkça şerit dolar.
  const lookupVersion = useTmdbLookupVersion();
  const catalogRails = useMemo(() => cachedRails(items, `${metaVersion}|${lookupVersion}`), [items, metaVersion, lookupVersion]);
  const [showAllRails, setShowAllRails] = useState(false);
  useEffect(() => startTransition(() => setShowAllRails(true)), []);
  // The user's own lists right under "Devam et": on a phone the sidebar with
  // "Listelerim" sits behind the menu button, so they would be easy to miss.
  const lists = useLists();
  const listRails = useMemo<Rail[]>(
    () =>
      lists
        .filter(l => l.entries.length > 0)
        .map(l => ({
          id: `list-${l.id}`,
          title: l.name,
          items: listItems(l, items).slice(0, RAIL_SIZE),
          onRemove: (item: MediaItem) => removeFromList(l.id, item),
          removeLabel: tx('Listeden çıkar'),
        })),
    [lists, items],
  );
  const genreRails = useGenreRails(items);
  const finished = useFinishedEntries(RAIL_SIZE);
  const watchedRail = useMemo<Rail | null>(
    () =>
      finished.length > 0
        ? {
            id: 'watched',
            title: tx('İzlediklerin'),
            items: finished.map(e => e.item),
            onRemove: (item: MediaItem) => forgetEntry(historyKey(item)),
            removeLabel: tx('Geçmişten sil'),
          }
        : null,
    [finished],
  );
  const [editing, setEditing] = useState<string | null>(null);
  // Düzenleme modunda Esc ile çıkılır (odak bir metin alanındaysa dokunulmaz).
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      setEditing(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing]);
  const forYou = useForYou(items, RAIL_SIZE);
  const forYouRail = useMemo<Rail | null>(
    () =>
      forYou.length >= 4
        ? {id: 'for-you', title: tx('Sana özel'), items: forYou}
        : null,
    [forYou],
  );
  const rails = useMemo(
    () => [
      ...(newEpisodesRail ? [newEpisodesRail] : []),
      ...(continueRail ? [continueRail] : []),
      ...(forYouRail ? [forYouRail] : []),
      ...listRails,
      ...catalogRails.filter(rail => rail.id !== 'popular'),
      ...genreRails,
      ...(watchedRail ? [watchedRail] : []),
    ].map(rail => {
      // Aynı içerik bir rafta iki kez görünmesin (yinelenen React anahtarı da olur).
      const seen = new Set<string>();
      const items = rail.items.filter(item => !seen.has(item.url) && !!seen.add(item.url));
      return items.length === rail.items.length ? rail : {...rail, items};
    }),
    [newEpisodesRail, continueRail, forYouRail, listRails, catalogRails, genreRails, watchedRail],
  );
  // Düzenlenen raf boşalıp kaybolursa düzenleme modu kapanır; raf yeniden
  // dolduğunda "Kaldır" düğmeleriyle açılmaz.
  useEffect(() => {
    if (editing && !rails.some(rail => rail.id === editing)) setEditing(null);
  }, [editing, rails]);
  // İlk seçim gün boyunca sabit. Sonraki başlıklar elle değiştirilebilir.
  const featured = useMemo(() => {
    const popular = catalogRails.find(r => r.id === 'popular')?.items ?? items;
    const candidates = popular.filter(i => i.poster && !isSideCatalogItem(i));
    const pool = candidates.length > 0 ? candidates : popular.filter(i => i.poster);
    const top = (pool.length ? pool : popular).slice(0, 12);
    const offset = todaySeed() % Math.max(1, top.length);
    const ordered = [...top.slice(offset), ...top.slice(0, offset), ...popular];
    return Array.from(new Map(ordered.map(item => [item.url, item])).values()).slice(0, 5);
  }, [catalogRails, items]);

  // İlk 10: popüler rafın ilk on içeriği, büyük sıra numaralarıyla.
  const top10 = useMemo(() => {
    const popular = catalogRails.find(r => r.id === 'popular')?.items ?? [];
    return popular.slice(0, 10);
  }, [catalogRails]);
  // İlk 10, kişisel raflardan ("Devam et", "Sana özel"…) hemen sonra.
  const top10After = (newEpisodesRail ? 1 : 0) + (continueRail ? 1 : 0) + (forYouRail ? 1 : 0) - 1;
  const play = onPlay ?? onOpen;
  useBillboardShell(featured.length > 0 && !isLoading && items.length > 0);

  if (isLoading && items.length === 0) {
    return <Center minHeight="60dvh"><Spinner size="xl" aria-label={tx('İçerikler yükleniyor')} /></Center>;
  }
  if (items.length === 0) {
    return <MediaGrid items={items} isLoading={isLoading} busyUrl={busyUrl} query="" onOpen={onOpen} onRetry={onRetry} />;
  }

  const top10Rail = top10.length > 0 && (
    <section className={`${cardStyles.rail} ${cardStyles.top10Rail}`}>
      <VStack gap={3}>
        <HStack gap={3} vAlign="center" className={featured.length && top10After < 0 ? cardStyles.overHeroTitle : undefined}>
          <StackItem size="fill"><Heading level={2}>{tx('Bugünün popülerleri')}</Heading></StackItem>
          <Button label={tx('Tümünü gör')} variant="ghost" size="sm" onClick={() => onShowAll('all')} />
        </HStack>
        <Rail gap={3} label={tx('Bugünün popülerleri')}>
          {top10.map((item, i) => (
            <Top10Card key={item.url} item={item} rank={i + 1} width={Math.round(CARD_WIDTH * .84)} onOpen={onOpen} />
          ))}
        </Rail>
      </VStack>
    </section>
  );

  return (
    <HoverPreviewProvider onPlay={play} onOpen={onOpen}>
    {featured.length > 0 && <FeaturedHero choices={featured} busyUrl={busyUrl} onOpen={play} onInfo={onOpen} />}
    <div ref={railsRef} className={featured.length ? cardStyles.overHero : undefined}>
    <VStack gap={8}>
      {top10After < 0 && top10Rail}
      {(showAllRails ? rails : rails.slice(0, FIRST_RAILS)).map((rail, index) => (
        <Fragment key={rail.id}>
        {/* Ekran dışındaki raflar çizilmez (content-visibility): kaydırma hafifler. */}
        <div className={cardStyles.rail}>
        <VStack gap={2}>
          <HStack gap={3} vAlign="end" className={featured.length && top10After >= 0 && index === 0 ? cardStyles.overHeroTitle : undefined}>
            <StackItem size="fill">
              {/* v2: akış platformlarındaki gibi raf başlığı tek başına, açıklamasız. */}
              <Heading level={3} accessibilityLevel={2} maxLines={1}>{rail.title}</Heading>
            </StackItem>
            {rail.onRemove && (
              <Button
                label={editing === rail.id ? tx('Bitti') : tx('Düzenle')}
                variant={editing === rail.id ? 'primary' : 'ghost'}
                size="sm"
                onClick={() => setEditing(editing === rail.id ? null : rail.id)}
              />
            )}
            {rail.target && (
              <Button label={tx('Tümünü gör')} variant="ghost" size="sm" onClick={() => onShowAll(rail.target as RailTarget)} />
            )}
          </HStack>
          <Rail gap={3} label={rail.title}>
            {rail.items.map(item =>
              editing === rail.id && rail.onRemove ? (
                <VStack key={item.url} gap={2} width={CARD_WIDTH}>
                  <BackdropCard
                    item={item}
                    width={CARD_WIDTH}
                    isBusy={busyUrl === item.url}
                    onOpen={onOpen}
                    caption={rail.captions?.[item.url]}
                    episode={rail.episodes?.[item.url]}
                  />
                  <Button
                    label={rail.removeLabel ?? tx('Kaldır')}
                    variant="secondary"
                    size="sm"
                    onClick={() => rail.onRemove?.(item)}
                  />
                </VStack>
              ) : (
                <BackdropCard
                  key={item.url}
                  item={item}
                  width={CARD_WIDTH}
                  isBusy={busyUrl === item.url}
                  onOpen={onOpen}
                  caption={rail.captions?.[item.url]}
                  episode={rail.episodes?.[item.url]}
                  isBare
                />
              ),
            )}
          </Rail>
        </VStack>
        </div>
        {index === top10After && top10Rail}
        </Fragment>
      ))}
    </VStack>
    </div>
    </HoverPreviewProvider>
  );
});

/**
 * Raf kartı genişliği: akış platformlarındaki gibi ekran genişliğine göre
 * 6 / 5 / 4 / 3 / 2 kart sığar, bir sonrakinin ucu görünür. Ayarlardaki kart
 * boyu bir kart azaltır ya da artırır.
 */
function useRowCardWidth(): [(el: HTMLDivElement | null) => void, number] {
  // Callback ref: kapsayıcı yüklenme ekranından sonra bağlanır; gözlemci her
  // çizimde yeniden kurulmaz, yalnız öğe değişince kurulur.
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const {density} = useSettings();
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  const base = width >= 1280 ? 6 : width >= 1000 ? 5 : width >= 760 ? 4 : width >= 480 ? 3 : 2;
  const count = Math.max(2, base + (density === 'compact' ? 1 : density === 'roomy' ? -1 : 0));
  const gap = 12;
  const peek = 0.22;
  const cardWidth = width > 0 ? Math.floor((width - gap * count) / (count + peek)) : 300;
  return [setEl, cardWidth];
}
