import {useMediaQuery} from '@astryxdesign/core/hooks';
import {Suspense, lazy, memo, useCallback, useDeferredValue, useEffect, useMemo, useState} from 'react';
import {Grid} from '@astryxdesign/core/Grid';
import {ClickableCard} from '@astryxdesign/core/ClickableCard';
import {AspectRatio} from '@astryxdesign/core/AspectRatio';
import {Center} from '@astryxdesign/core/Center';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Selector} from '@astryxdesign/core/Selector';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {Banner} from '@astryxdesign/core/Banner';
import {ArrowCounterClockwise, Bell, BellRinging, Broadcast, CalendarBlank, SquaresFour, CaretLeft, CaretRight, Eye, EyeSlash, ListPlus, Star, WarningCircle} from '@phosphor-icons/react';
import {useToast} from '@astryxdesign/core/Toast';
import {moveFavorite} from './liveFavorites';
import {hasReminder, toggleHiddenChannel, toggleReminder, useHiddenChannelIds, useRecentChannelIds, useReminders} from './liveExtras';

import {fold} from './robot';
import type {LiveChannel} from './api';
import {toggleFavorite, useFavoriteIds} from './liveFavorites';
import {PUBLIC_SOURCE, clockLabel, useLastPlayed, useLiveChannels, useLiveState, useNowNext} from './liveChannels';
import {setGroupHidden, useIptvConfig} from './iptvStore';
import {IptvSettingsDialog} from './IptvSettingsDialog';
import {useGuide} from './liveChannels';
import {tx} from './tx';

const GuideDialog = lazy(() => import('./LiveExtrasDialogs').then(m => ({default: m.GuideDialog})));
const MultiViewDialog = lazy(() => import('./LiveExtrasDialogs').then(m => ({default: m.MultiViewDialog})));

export {useLiveChannels} from './liveChannels';

/** Plays a channel; `list` is what the remote's channel up / down steps through. */
export type PlayChannel = (channel: LiveChannel, list: LiveChannel[]) => void;

/** Order of the public list's categories; the user's own groups follow alphabetically. */
const GROUP_ORDER = ['Genel', 'Haber', 'Spor', 'Film ve dizi', 'Çocuk', 'Belgesel', 'Müzik', 'Ekonomi', 'Dini', 'Eğitim', 'Meclis'];
/** Cards drawn at once; big subscription lists have thousands of channels. */
const PAGE = 120;

/** Son seçilen liste ve grup bu cihazda hatırlanır (sayfaya dönünce aynı süzgeç). */
const FILTER_KEY = 'ozgurce.live.filter';
function readSavedFilter(): {source: string; group: string} {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTER_KEY) ?? 'null') as {source?: unknown; group?: unknown} | null;
    return {
      source: typeof raw?.source === 'string' ? raw.source : 'all',
      group: typeof raw?.group === 'string' ? raw.group : 'all',
    };
  } catch {
    return {source: 'all', group: 'all'};
  }
}

/** Kimlikten kanala hızlı erişim (favoriler / son izlenenler her çizimde tüm listeyi taramasın). */
function useChannelIndex(channels: LiveChannel[]): Map<string, LiveChannel> {
  return useMemo(() => new Map(channels.map(c => [c.id, c])), [channels]);
}

function pickChannels(ids: readonly string[], index: Map<string, LiveChannel>): LiveChannel[] {
  return ids.map(id => index.get(id)).filter((c): c is LiveChannel => Boolean(c));
}

function sortedGroups(channels: LiveChannel[], hidden: string[]): string[] {
  const present = new Set(channels.map(c => c.group));
  hidden.forEach(g => present.delete(g));
  const known = GROUP_ORDER.filter(g => present.has(g));
  const rest = [...present].filter(g => !GROUP_ORDER.includes(g)).sort((a, b) => a.localeCompare(b, 'tr'));
  return [...known, ...rest];
}

/** "Şimdi / sonra" from the guide, when the channel has one. */
function NowNextInfo({channelId, channelName}: {channelId: string; channelName: string}) {
  const info = useNowNext(channelId);
  const reminders = useReminders();
  const showToast = useToast();
  if (!info) return null;
  const next = info.next;
  const isSet = next ? hasReminder(reminders, channelId, next.start) : false;
  return (
    <VStack gap={1}>
      {info.now && (
        <>
          <Text type="supporting" maxLines={1}>
            {info.now.title || tx('Program')}
          </Text>
          <ProgressBar label={tx('{0} ne kadar ilerledi', info.now.title)} isLabelHidden value={info.progress} max={100} />
        </>
      )}
      {next && (
        <HStack gap={1} vAlign="center" justify="between">
          <Text type="supporting" color="secondary" maxLines={1}>
            {tx('Sonra {0} · {1}', clockLabel(next.start), next.title)}
          </Text>
          <IconButton
            label={isSet ? tx('Hatırlatıcıyı kaldır') : tx('Başlamadan 5 dakika önce hatırlat')}
            tooltip={isSet ? tx('Hatırlatıcıyı kaldır') : tx('Başlamadan 5 dk önce hatırlat')}
            variant="ghost"
            size="sm"
            icon={isSet ? <BellRinging weight="fill" /> : <Bell />}
            onClick={() => {
              const on = toggleReminder({channelId, channelName, title: next.title || tx('Program'), start: next.start});
              showToast({
                body: on ? tx('{0} · {1}: 5 dakika önce hatırlatılacak', clockLabel(next.start), next.title) : tx('Hatırlatıcı kaldırıldı'),
                uniqueID: 'live-reminder',
              });
            }}
          />
        </HStack>
      )}
    </VStack>
  );
}

export const ChannelCard = memo(function ChannelCard({
  channel,
  width,
  isFavorite,
  isHidden = false,
  onMove,
  onPlay,
}: {
  channel: LiveChannel;
  width?: number;
  isFavorite: boolean;
  /** Gizlenmiş kanal ("Gizlenenler" açıkken görünür). */
  isHidden?: boolean;
  /** Favoriler sekmesi: kanalı sola / sağa taşıma düğmeleri. */
  /** Verilirse kartta sıralama düğmeleri çıkar (favoriler). */
  onMove?: (id: string, delta: -1 | 1) => void;
  onPlay: (channel: LiveChannel) => void;
}) {
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <ClickableCard
      data-card=""
      label={tx('{0} canlı izle', channel.name)}
      padding={0}
      width={width}
      onClick={() => onPlay(channel)}>
      <VStack gap={0}>
        <AspectRatio ratio={16 / 9} fit="contain">
          {channel.logo && !logoFailed ? (
            <img src={channel.logo} alt="" loading="lazy" decoding="async" onError={() => setLogoFailed(true)} />
          ) : (
            <Center>
              <Icon icon={Broadcast} size="lg" color="tertiary" />
            </Center>
          )}
        </AspectRatio>
        <VStack gap={2} padding={3}>
          <Text weight="semibold" maxLines={1}>
            {channel.name}
          </Text>
          <NowNextInfo channelId={channel.id} channelName={channel.name} />
          <HStack gap={2} vAlign="center" justify="between">
            <Text type="supporting" color="secondary" maxLines={1}>
              {[channel.chno != null ? String(channel.chno) : null, tx(channel.group), channel.quality].filter(Boolean).join(' • ')}
            </Text>
            <HStack gap={1} vAlign="center">
              {channel.isPartTime && <Token label={tx('Saatli')} size="sm" />}
              {onMove && (
                <>
                  <IconButton label={tx('Sola taşı')} tooltip={tx('Sola taşı')} variant="ghost" size="sm" icon={<CaretLeft />} onClick={() => onMove(channel.id, -1)} />
                  <IconButton label={tx('Sağa taşı')} tooltip={tx('Sağa taşı')} variant="ghost" size="sm" icon={<CaretRight />} onClick={() => onMove(channel.id, 1)} />
                </>
              )}
              {!onMove && (
                <IconButton
                  label={isHidden ? tx('Kanalı yeniden göster') : tx('Kanalı gizle')}
                  tooltip={isHidden ? tx('Yeniden göster') : tx('Gizle')}
                  variant="ghost"
                  size="sm"
                  icon={isHidden ? <Eye /> : <EyeSlash />}
                  onClick={() => toggleHiddenChannel(channel.id)}
                />
              )}
              <IconButton
                label={isFavorite ? tx('Favorilerden çıkar') : tx('Favorilere ekle')}
                tooltip={isFavorite ? tx('Favorilerden çıkar') : tx('Favorilere ekle')}
                variant="ghost"
                size="sm"
                icon={<Star weight={isFavorite ? 'fill' : 'regular'} />}
                onClick={() => toggleFavorite(channel.id)}
              />
            </HStack>
          </HStack>
        </VStack>
      </VStack>
    </ClickableCard>
  );
});

/** Lists that failed while others loaded. */
function ListErrors() {
  const config = useIptvConfig();
  const {errors} = useLiveState();
  const entries = Object.entries(errors);
  if (entries.length === 0) return null;
  const name = (id: string) => (id === PUBLIC_SOURCE ? tx('Herkese açık liste') : config.lists.find(l => l.id === id)?.name ?? tx('Liste'));
  return (
    <VStack gap={2}>
      {entries.map(([id, msg]) => (
        <Banner key={id} status="warning" title={tx('{0} açılmadı', name(id))} description={msg} collapsible={false} />
      ))}
    </VStack>
  );
}

/** Desktop "Canlı TV" page: search, list and group filters, the channel grid. */
export function LiveTv({onPlay}: {onPlay: PlayChannel}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const config = useIptvConfig();
  const favoriteIds = useFavoriteIds();
  const last = useLastPlayed();
  const [tab, setTab] = useState(() => (favoriteIds.length > 0 ? 'fav' : 'all'));
  const [saved] = useState(readSavedFilter);
  const [group, setGroup] = useState(saved.group);
  const [source, setSource] = useState(saved.source);
  const isPhone = useMediaQuery('(max-width: 45rem)', false);
  const [filter, setFilter] = useState('');
  // Binlerce kanalda yazarken giriş takılmasın: süzme bir sonraki boş karede yapılır.
  const deferredFilter = useDeferredValue(filter);
  useEffect(() => {
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify({source, group}));
    } catch {
      /* depolama kapalıysa hatırlanmaz */
    }
  }, [source, group]);
  const [shown, setShown] = useState(PAGE);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isMultiOpen, setIsMultiOpen] = useState(false);
  const hasGuide = Object.keys(useGuide()).length > 0;
  const hiddenIds = useHiddenChannelIds();
  const [showHidden, setShowHidden] = useState(false);
  useEffect(() => {
    if (hiddenIds.length === 0) setShowHidden(false);
  }, [hiddenIds.length]);
  const recentIds = useRecentChannelIds();
  const channelIndex = useChannelIndex(channels);
  const recent = useMemo(() => pickChannels([...recentIds].reverse(), channelIndex).slice(0, 8), [recentIds, channelIndex]);

  const hidden = config.hiddenGroups;
  // Kaldırılmış bir liste hatırlanmışsa "Tüm listeler"e düş (yoksa ekran boş kalırdı).
  const sourceExists =
    source === 'all' || (source === PUBLIC_SOURCE ? config.showPublic : config.lists.some(l => l.id === source));
  const activeSource = sourceExists ? source : 'all';
  const inSource = useMemo(
    () => (activeSource === 'all' ? channels : channels.filter(c => (c.source || PUBLIC_SOURCE) === activeSource)),
    [channels, activeSource],
  );
  const groups = useMemo(() => sortedGroups(inSource, hidden), [inSource, hidden]);
  // Favoriler kullanıcının sırasıyla (yıldızlanma sırası; oklarla değiştirilir).
  const favorites = useMemo(() => pickChannels(favoriteIds, channelIndex), [channelIndex, favoriteIds]);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const hiddenSet = useMemo(() => new Set(hiddenIds), [hiddenIds]);

  // Son favori çıkarılınca (ya da favoriler henüz yüklenmemişken) "Favoriler" sekmesi kaybolur: "Tümü"ne düş.
  const activeTab = tab === 'fav' && favorites.length === 0 ? 'all' : tab;
  useEffect(() => {
    if (tab === 'fav' && favorites.length === 0 && channels.length > 0 && !isLoading) setTab('all');
  }, [tab, favorites.length, channels.length, isLoading]);

  // Hatırlanan grup artık yoksa (liste değişti / grup gizlendi) "Tüm gruplar" geçerli olsun.
  const activeGroup = groups.includes(group) ? group : 'all';
  const visible = useMemo(() => {
    const needle = fold(deferredFilter.trim());
    const hiddenGroupSet = new Set(hidden);
    const pool =
      activeTab === 'fav'
        ? favorites.filter(c => activeSource === 'all' || (c.source || PUBLIC_SOURCE) === activeSource)
        : inSource;
    return pool.filter(
      c =>
        (activeTab === 'fav' || (!hiddenGroupSet.has(c.group) && hiddenSet.has(c.id) === showHidden)) &&
        (activeGroup === 'all' || c.group === activeGroup) &&
        (!needle || fold(c.name).includes(needle) || (c.chno != null && String(c.chno) === needle)),
    );
  }, [inSource, favorites, activeSource, activeTab, activeGroup, deferredFilter, hidden, hiddenSet, showHidden]);
  // Sabit geri çağrı: memo'lu kanal kartları her tuş vuruşunda yeniden çizilmesin.
  const playFromVisible = useCallback((channel: LiveChannel) => onPlay(channel, visible), [onPlay, visible]);
  const moveVisible = useCallback(
    (id: string, delta: -1 | 1) => moveFavorite(id, delta, visible.map(c => c.id)),
    [visible],
  );

  const sourceOptions = [
    {value: 'all', label: tx('Tüm listeler')},
    ...config.lists.map(l => ({value: l.id, label: l.name})),
    ...(config.showPublic ? [{value: PUBLIC_SOURCE, label: tx('Herkese açık')}] : []),
  ];
  const settings = isSettingsOpen && <IptvSettingsDialog onClose={() => setIsSettingsOpen(false)} />;

  if (isLoading && channels.length === 0) {
    return (
      <Center padding={10}>
        <Spinner
          size="lg"
          label={
            config.showPublic
              ? tx('Kanallar getiriliyor ve yayında olanlar denetleniyor (yarım dakika sürebilir)…')
              : tx('Kanallar getiriliyor…')
          }
        />
      </Center>
    );
  }

  if (channels.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Icon icon={error ? WarningCircle : Broadcast} size="lg" />}
          title={error ? tx('Kanal listesi alınamadı') : tx('Henüz kanal yok')}
          description={error ?? tx('Kendi IPTV listeni ekleyebilir ya da herkese açık kanalları açabilirsin.')}
          actions={
            <HStack gap={2}>
              <Button label={tx('Listeleri yönet')} variant="primary" onClick={() => setIsSettingsOpen(true)} />
              {error && <Button label={tx('Tekrar dene')} onClick={reload} />}
            </HStack>
          }
        />
        {settings}
      </>
    );
  }

  return (
    <VStack gap={5}>
      <HStack gap={3} vAlign="center" wrap="wrap">
        <StackItem size="fill">
          <TextInput
            label={tx('Kanal ara')}
            isLabelHidden
            type="search"
            placeholder={tx('Kanal adı ya da numarası…')}
            value={filter}
            onChange={v => {
              setFilter(v);
              setShown(PAGE);
            }}
            startIcon="search"
            hasClear
          />
        </StackItem>
        {sourceOptions.length > 2 && (
          <Selector
            label={tx('Liste')}
            isLabelHidden
            width={190}
            options={sourceOptions}
            value={activeSource}
            onChange={v => {
              setSource(v ?? 'all');
              setGroup('all');
              setShown(PAGE);
            }}
          />
        )}
        <Selector
          label={tx('Grup')}
          isLabelHidden
          width={200}
          hasSearch={groups.length > 12}
          options={[{value: 'all', label: tx('Tüm gruplar')}, ...groups.map(g => ({value: g, label: tx(g)}))]}
          value={activeGroup}
          onChange={v => {
            setGroup(v ?? 'all');
            setShown(PAGE);
          }}
        />
        {activeGroup !== 'all' && (
          <Button
            label={tx('Bu grubu gizle')}
            variant="ghost"
            onClick={() => {
              setGroupHidden(activeGroup, true);
              setGroup('all');
            }}
          />
        )}
        {hiddenIds.length > 0 && activeTab !== 'fav' && (
          <Button
            label={showHidden ? tx('Gizlenenleri kapat') : tx('Gizlenenler ({0})', hiddenIds.length)}
            variant={showHidden ? 'secondary' : 'ghost'}
            icon={<Icon icon={showHidden ? Eye : EyeSlash} />}
            onClick={() => setShowHidden(v => !v)}
          />
        )}
        {last && (
          <Button
            label={tx('Son kanal: {0}', last.channel.name)}
            variant="ghost"
            icon={<Icon icon={ArrowCounterClockwise} />}
            onClick={() => onPlay(last.channel, last.list)}
          />
        )}
        {hasGuide && <Button label={tx('Rehber')} variant="ghost" icon={<Icon icon={CalendarBlank} />} onClick={() => setIsGuideOpen(true)} />}
        {channels.length >= 2 && (
          <Button label={tx('Çoklu ekran')} variant="ghost" icon={<Icon icon={SquaresFour} />} onClick={() => setIsMultiOpen(true)} />
        )}
        <Button
          label={tx('Listeler')}
          variant="secondary"
          icon={<Icon icon={ListPlus} />}
          onClick={() => setIsSettingsOpen(true)}
        />
        <Suspense fallback={null}>
          {isGuideOpen && (
            <GuideDialog
              channels={visible}
              onPlay={channel => {
                setIsGuideOpen(false);
                onPlay(channel, visible);
              }}
              onClose={() => setIsGuideOpen(false)}
            />
          )}
          {isMultiOpen && (
            <MultiViewDialog
              channels={channels}
              initial={(favorites.length >= 2 ? favorites : visible).slice(0, 4)}
              onOpenChannel={channel => {
                setIsMultiOpen(false);
                onPlay(channel, channels);
              }}
              onClose={() => setIsMultiOpen(false)}
            />
          )}
        </Suspense>
        <Button label={tx('Yenile')} variant="ghost" isLoading={isLoading} onClick={reload} />
      </HStack>
      <TabList
        value={activeTab}
        onChange={v => {
          setTab(v);
          setShown(PAGE);
        }}
        hasDivider>
        {favorites.length > 0 && <Tab value="fav" label={tx('Favoriler ({0})', favorites.length)} />}
        <Tab value="all" label={tx('Tümü ({0})', channels.length)} />
      </TabList>
      <ListErrors />
      {recent.length > 1 && (
        <HStack gap={2} vAlign="center" wrap="wrap">
          <Text type="supporting" color="secondary">
            {tx('Son izlenenler:')}
          </Text>
          {recent.map(c => (
            <Button key={c.id} label={c.name} variant="secondary" size="sm" onClick={() => onPlay(c, channels)} />
          ))}
        </HStack>
      )}
      {visible.length === 0 ? (
        <EmptyState
          isCompact
          title={tx('Kanal yok')}
          description={activeTab === 'fav' ? tx('Kanal kartındaki yıldızla favori ekleyebilirsin.') : tx('Bu filtreye uyan kanal bulunamadı.')}
        />
      ) : (
        <VStack gap={4}>
          <Grid columns={{minWidth: isPhone ? 150 : 200, max: 8}} gap={isPhone ? 2 : 4}>
            {visible.slice(0, shown).map(c => (
              <ChannelCard
                key={c.id + c.url}
                channel={c}
                isFavorite={favoriteSet.has(c.id)}
                isHidden={hiddenSet.has(c.id)}
                onMove={activeTab === 'fav' && !filter ? moveVisible : undefined}
                onPlay={playFromVisible}
              />
            ))}
          </Grid>
          {visible.length > shown && (
            <HStack hAlign="center">
              <Button
                label={tx('Daha fazla göster ({0} kanal daha)', visible.length - shown)}
                variant="secondary"
                onClick={() => setShown(n => n + PAGE * 2)}
              />
            </HStack>
          )}
        </VStack>
      )}
      <Text type="supporting" color="secondary">
        {tx('Herkese açık kanallar iptv-org listesinden gelir; yalnızca şifresiz yayın yapan ve şu an açılabilenler gösterilir. Kendi listen ancak senin aboneliğinle açılır. Oynatıcıda rakamlarla kanal numarasına, Backspace ile son kanala geçebilirsin.')}
      </Text>
      {settings}
    </VStack>
  );
}

/** TV'de bir grup satırında çizilen kanal sayısı; arama sonuçlarında sınır daha yüksek. */
const ROW_LIMIT = 60;
const SEARCH_LIMIT = 400;
/** TV'de ilk çizilen grup satırı sayısı; büyük abonelik listelerinde yüzlerce grup olabilir. */
const GROUP_STEP = 8;

/** TV layout: one row per group. */
export function LiveTvRows({onPlay, cardWidth}: {onPlay: PlayChannel; cardWidth: number}) {
  const {channels, isLoading, error, reload} = useLiveChannels();
  const config = useIptvConfig();
  const favoriteIds = useFavoriteIds();
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [groupLimit, setGroupLimit] = useState(GROUP_STEP);
  const [expanded, setExpanded] = useState<Record<string, true>>({});
  const settings = isSettingsOpen && <IptvSettingsDialog onClose={() => setIsSettingsOpen(false)} />;
  const channelIndex = useChannelIndex(channels);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const deferredFilter = useDeferredValue(filter);
  const rows = useMemo(() => {
    const hiddenGroupSet = new Set(config.hiddenGroups);
    const visible = channels.filter(c => !hiddenGroupSet.has(c.group));
    // Arama: ad ya da kanal numarası; sonuçlar tek satırda.
    const needle = fold(deferredFilter.trim());
    if (needle) {
      const found = visible.filter(c => fold(c.name).includes(needle) || (c.chno != null && String(c.chno) === needle));
      return found.length > 0 ? [{group: tx('“{0}” için {1} kanal', deferredFilter.trim(), found.length), items: found, limit: SEARCH_LIMIT}] : [];
    }
    // Kanalları tek geçişte gruplara ayır (grup başına tüm listeyi taramak yerine).
    const byGroup = new Map<string, LiveChannel[]>();
    for (const c of visible) {
      const list = byGroup.get(c.group);
      if (list) list.push(c);
      else byGroup.set(c.group, [c]);
    }
    return [
      // Favoriler kullanıcının sırasıyla (masaüstündeki gibi).
      {
        group: tx('Favoriler'),
        items: pickChannels(favoriteIds, channelIndex),
      },
      ...sortedGroups(visible, config.hiddenGroups).map(g => ({group: tx(g), items: byGroup.get(g) ?? [], isGroup: true})),
    ].filter(r => r.items.length > 0);
  }, [channels, channelIndex, favoriteIds, config.hiddenGroups, deferredFilter]);
  // Satır başına sabit oynatma geri çağrısı: memo'lu kartlar arama dışı güncellemelerde yeniden çizilmesin.
  const rowPlayers = useMemo(
    () => {
      // Grup satırından açılan kanalda ileri / geri bütün kanalları gezer (tek kanallı grupta takılmaz);
      // favorilerde ve aramada yalnız o satır.
      const all = rows.flatMap(r => ('isGroup' in r ? r.items : []));
      return new Map(rows.map(r => [r.items, (ch: LiveChannel) => onPlay(ch, 'isGroup' in r ? all : r.items)] as const));
    },
    [rows, onPlay],
  );

  if (isLoading && channels.length === 0) {
    return (
      <Center padding={10}>
        <Spinner size="xl" label={tx('Kanallar denetleniyor…')} />
      </Center>
    );
  }
  if (channels.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Icon icon={error ? WarningCircle : Broadcast} size="lg" />}
          title={error ? tx('Kanal listesi alınamadı') : tx('Henüz kanal yok')}
          description={error ?? tx('Kendi IPTV listeni ekleyebilir ya da herkese açık kanalları açabilirsin.')}
          actions={
            <HStack gap={2}>
              <Button label={tx('Listeleri yönet')} variant="primary" onClick={() => setIsSettingsOpen(true)} />
              {error && <Button label={tx('Tekrar dene')} onClick={reload} />}
            </HStack>
          }
        />
        {settings}
      </>
    );
  }
  const shownRows = rows.slice(0, groupLimit);
  const playRow = (items: LiveChannel[]) => rowPlayers.get(items) ?? ((ch: LiveChannel) => onPlay(ch, items));
  return (
    <VStack gap={6}>
      <HStack gap={3} vAlign="center" wrap="wrap">
        <StackItem size="fill">
          <TextInput
            label={tx('Kanal ara')}
            isLabelHidden
            type="search"
            size="lg"
            placeholder={tx('Kanal adı ya da numarası…')}
            value={filter}
            onChange={v => {
              setFilter(v);
              setGroupLimit(GROUP_STEP);
            }}
            startIcon="search"
            hasClear
          />
        </StackItem>
        <Button label={tx('IPTV listeleri')} variant="secondary" icon={<Icon icon={ListPlus} />} onClick={() => setIsSettingsOpen(true)} />
        <Button label={tx('Yenile')} variant="ghost" isLoading={isLoading} onClick={reload} />
      </HStack>
      <ListErrors />
      {settings}
      {rows.length === 0 && <EmptyState isCompact title={tx('Kanal yok')} description={tx('Bu aramaya uyan kanal bulunamadı.')} />}
      {shownRows.map(row => {
        const limit = 'limit' in row && typeof row.limit === 'number' ? row.limit : ROW_LIMIT;
        const isExpanded = Boolean(expanded[row.group]);
        const items = isExpanded ? row.items : row.items.slice(0, limit);
        const rest = row.items.length - items.length;
        return (
          <VStack key={row.group} gap={3}>
            <Heading level={2}>{row.group}</Heading>
            <Grid columns={{minWidth: cardWidth, max: 10}} gap={3}>
              {items.map(c => (
                <ChannelCard
                  key={c.id + c.url}
                  channel={c}
                  isFavorite={favoriteSet.has(c.id)}
                  onPlay={playRow(row.items)}
                />
              ))}
            </Grid>
            {/* Sınırın ötesindeki kanallar kumandayla da açılabilsin (yalnız arama değil). */}
            {rest > 0 && (
              <HStack hAlign="center">
                <Button
                  label={tx('Tümünü göster ({0} kanal daha)', rest)}
                  variant="secondary"
                  size="lg"
                  onClick={() => setExpanded(e => ({...e, [row.group]: true}))}
                />
              </HStack>
            )}
          </VStack>
        );
      })}
      {rows.length > shownRows.length && (
        <HStack hAlign="center">
          <Button
            label={tx('Daha fazla grup göster ({0} grup daha)', rows.length - shownRows.length)}
            variant="secondary"
            size="lg"
            onClick={() => setGroupLimit(n => n + GROUP_STEP)}
          />
        </HStack>
      )}
    </VStack>
  );
}
