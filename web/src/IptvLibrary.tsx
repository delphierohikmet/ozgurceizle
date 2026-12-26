import {useMemo, useState} from 'react';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Center} from '@astryxdesign/core/Center';
import {Icon} from '@astryxdesign/core/Icon';
import {Spinner} from '@astryxdesign/core/Spinner';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {TabList, Tab} from '@astryxdesign/core/TabList';
import {Selector} from '@astryxdesign/core/Selector';
import {Banner} from '@astryxdesign/core/Banner';
import {ArrowClockwise, FilmReel, ListPlus} from '@phosphor-icons/react';

import type {MediaItem, MediaType} from './api';
import {MediaGrid} from './MediaGrid';
import {IptvSettingsDialog} from './IptvSettingsDialog';
import {useIptvConfig} from './iptvStore';
import {useIptvLibrary} from './iptvArchive';
import {fold} from './robot';
import {tx} from './tx';

interface IptvLibraryProps {
  busyUrl: string | null;
  onOpen: (item: MediaItem) => void;
}

/** Films and series from the user's own IPTV lists, opened like any catalog title. */
export function IptvLibrary({busyUrl, onOpen}: IptvLibraryProps) {
  const config = useIptvConfig();
  const {items, errors, isLoading, reload} = useIptvLibrary();
  const [type, setType] = useState<MediaType>('movie');
  const [group, setGroup] = useState('all');
  const [listId, setListId] = useState('all');
  const [filter, setFilter] = useState('');
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  const counts = useMemo(() => {
    let movie = 0;
    let series = 0;
    for (const i of items) {
      if (i.mediaType === 'series') series++;
      else movie++;
    }
    return {movie, series};
  }, [items]);

  const ofType = useMemo(
    () => items.filter(i => i.mediaType === type && (listId === 'all' || i.listId === listId)),
    [items, type, listId],
  );
  const groups = useMemo(
    () => [...new Set(ofType.map(i => i.group))].sort((a, b) => a.localeCompare(b, 'tr')),
    [ofType],
  );
  const activeGroup = groups.includes(group) ? group : 'all';
  const shown = useMemo(() => {
    const q = fold(filter.trim());
    return ofType.filter(i => (activeGroup === 'all' || i.group === activeGroup) && (!q || fold(i.title).includes(q)));
  }, [ofType, activeGroup, filter]);

  const settings = isSettingsOpen && <IptvSettingsDialog onClose={() => setIsSettingsOpen(false)} />;
  const errorList = Object.entries(errors);

  if (config.lists.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Icon icon={FilmReel} size="lg" />}
          title={tx('Henüz IPTV listen yok')}
          description={tx('IPTV aboneliğinin M3U adresini ya da Xtream Codes bilgilerini eklersen, listedeki filmler ve diziler burada çıkar.')}
          actions={<Button label={tx('Liste ekle')} variant="primary" icon={<Icon icon={ListPlus} />} onClick={() => setIsSettingsOpen(true)} />}
        />
        {settings}
      </>
    );
  }

  if (isLoading && items.length === 0) {
    return (
      <Center padding={10}>
        <Spinner size="lg" label={tx('Filmler ve diziler getiriliyor (büyük listelerde biraz sürebilir)…')} />
      </Center>
    );
  }

  if (items.length === 0) {
    return (
      <>
        <EmptyState
          icon={<Icon icon={FilmReel} size="lg" />}
          title={tx('Listende film ya da dizi bulunamadı')}
          description={
            errorList.length > 0
              ? errorList.map(([name, err]) => `${name}: ${err}`).join(' • ')
              : tx('Listedeki kayıtların hepsi canlı kanal gibi görünüyor. Onları Canlı TV bölümünde izleyebilirsin.')
          }
          actions={
            <HStack gap={2}>
              <Button label={tx('Tekrar dene')} onClick={reload} />
              <Button label={tx('Listeleri yönet')} variant="secondary" onClick={() => setIsSettingsOpen(true)} />
            </HStack>
          }
        />
        {settings}
      </>
    );
  }

  return (
    <VStack gap={4}>
      {errorList.length > 0 && (
        <Banner
          status="warning"
          title={tx('Bazı listeler açılamadı')}
          description={errorList.map(([name, err]) => `${name}: ${err}`).join(' • ')}
        />
      )}
      <TabList
        value={type}
        onChange={v => {
          setType(v as MediaType);
          setGroup('all');
        }}
        hasDivider
      >
        <Tab value="movie" label={tx('Filmler ({0})', counts.movie)} />
        <Tab value="series" label={tx('Diziler ({0})', counts.series)} />
      </TabList>
      <HStack gap={2} vAlign="center" wrap="wrap">
        <TextInput
          label={tx('Arşivde ara')}
          isLabelHidden
          type="search"
          placeholder={type === 'movie' ? tx('Film adı…') : tx('Dizi adı…')}
          value={filter}
          onChange={setFilter}
          startIcon="search"
          hasClear
        />
        {config.lists.length > 1 && (
          <Selector
            label={tx('Liste')}
            isLabelHidden
            width={190}
            options={[{value: 'all', label: tx('Tüm listeler')}, ...config.lists.map(l => ({value: l.id, label: l.name}))]}
            value={listId}
            onChange={v => {
              setListId(v ?? 'all');
              setGroup('all');
            }}
          />
        )}
        {groups.length > 1 && (
          <Selector
            label={tx('Kategori')}
            isLabelHidden
            width={220}
            hasSearch={groups.length > 12}
            options={[{value: 'all', label: tx('Tüm kategoriler')}, ...groups.map(g => ({value: g, label: g}))]}
            value={activeGroup}
            onChange={v => setGroup(v ?? 'all')}
          />
        )}
        <Button
          label={isLoading ? tx('Yenileniyor…') : tx('Yenile')}
          variant="ghost"
          icon={<Icon icon={ArrowClockwise} />}
          isDisabled={isLoading}
          onClick={reload}
        />
        <Button label={tx('Listeler')} variant="secondary" icon={<Icon icon={ListPlus} />} onClick={() => setIsSettingsOpen(true)} />
      </HStack>
      {shown.length === 0 ? (
        <EmptyState isCompact title={tx('Sonuç yok')} description={tx('Aramana ya da seçtiğin kategoriye uyan bir şey yok.')} />
      ) : (
        <MediaGrid items={shown} isLoading={false} busyUrl={busyUrl} query={filter} onOpen={onOpen} onRetry={reload} />
      )}
      {settings}
    </VStack>
  );
}
