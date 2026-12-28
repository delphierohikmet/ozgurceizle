import {useEffect, useMemo, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Selector} from '@astryxdesign/core/Selector';
import {Switch} from '@astryxdesign/core/Switch';
import {Icon} from '@astryxdesign/core/Icon';
import {Shuffle} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {ensureTmdbLanguage} from './artwork';
import {GENRES, useMetaVersion} from './meta';
import {DEFAULT_RANDOM_FILTERS, getRandomFilters, randomPool, setRandomFilters} from './randomFilters';
import type {RandomFilters} from './randomFilters';
import {tx} from './tx';

const GENRE_OPTIONS = [{value: 'all', label: tx('Her tür')}, ...GENRES.map(g => ({value: g, label: tx(g)}))];
const ORIGIN_OPTIONS = [
  {value: 'all', label: tx('Yerli ve yabancı')},
  {value: 'local', label: tx('Yerli')},
  {value: 'foreign', label: tx('Yabancı')},
];

const YEARS = [
  {value: 'all', label: tx('Her yıl')},
  {value: '2020', label: tx('2020 ve sonrası')},
  {value: '2010', label: tx('2010 ve sonrası')},
  {value: '2000', label: tx('2000 ve sonrası')},
  {value: 'old', label: tx('2000 öncesi')},
];

/** Rastgele film: filtreleri seçip aç. Seçim hatırlanır. */
export function RandomDialog({
  catalog,
  isLoading,
  onPlay,
  onClose,
}: {
  catalog: MediaItem[];
  isLoading: boolean;
  onPlay: () => void;
  onClose: () => void;
}) {
  const [f, setF] = useState<RandomFilters>(getRandomFilters);
  const set = (patch: Partial<RandomFilters>) => setF(prev => ({...prev, ...patch}));
  const metaVersion = useMetaVersion();
  const [langVersion, setLangVersion] = useState(0);
  useEffect(() => {
    if (f.origin === 'all') return undefined;
    let timer: number | undefined;
    const stop = ensureTmdbLanguage(catalog, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLangVersion(v => v + 1), 400);
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [f.origin, catalog]);
  // metaVersion / langVersion: türler ve TMDB dilleri geldikçe sayı güncellensin.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const count = useMemo(() => randomPool(catalog, f).length, [catalog, f, metaVersion, langVersion]);

  const play = () => {
    setRandomFilters(f);
    onPlay();
  };

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={460}>
      <Layout
        header={<DialogHeader title={tx('Rastgele film')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Text color="secondary">{tx('Uygun filmlerden biri rastgele bir yerinden açılır.')}</Text>
              <Selector
                label={tx('Tür')}
                options={GENRE_OPTIONS}
                value={f.genre}
                onChange={v => set({genre: v ?? 'all'})}
              />
              <Selector
                label={tx('Yapım')}
                options={ORIGIN_OPTIONS}
                value={f.origin}
                onChange={v => set({origin: (v as RandomFilters['origin'] | null) ?? 'all'})}
              />
              <Selector label={tx('Yıl')} options={YEARS} value={f.years} onChange={v => set({years: v ?? 'all'})} />
              <Switch
                label={tx('Türkçe dublajlı olsun')}
                description={tx('Kaynaklar açılınca denetlenir; dublajı yoksa başka bir film seçilir.')}
                value={f.dubOnly}
                onChange={v => set({dubOnly: v})}
              />
              <Switch label={tx('Yalnızca izlemediklerim')} value={f.unwatchedOnly} onChange={v => set({unwatchedOnly: v})} />
              <Text type="supporting" color={count === 0 ? 'accent' : 'secondary'}>
                {count === 0 ? tx('Bu filtrelere uyan film yok.') : tx('{0} film uygun', count)}
              </Text>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={tx('Filtreleri sıfırla')} variant="ghost" onClick={() => setF(DEFAULT_RANDOM_FILTERS)} />
              <Button
                label={tx('Rastgele aç')}
                variant="primary"
                icon={<Icon icon={Shuffle} />}
                isLoading={isLoading}
                isDisabled={count === 0}
                onClick={play}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
