import {useDeferredValue, useMemo, useState} from 'react';
import {Button} from '@astryxdesign/core/Button';
import {Dialog} from '@astryxdesign/core/Dialog';
import {Icon} from '@astryxdesign/core/Icon';
import {Kbd} from '@astryxdesign/core/Kbd';
import {Layout, LayoutContent} from '@astryxdesign/core/Layout';
import {List, ListItem} from '@astryxdesign/core/List';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {TextInput} from '@astryxdesign/core/TextInput';
import {useListFocus} from '@astryxdesign/core/hooks';
import {CaretRight, ClockCounterClockwise, FilmSlate, MagnifyingGlass, Television} from '@phosphor-icons/react';

import type {MediaItem} from './api';
import {useT} from './i18n';
import {indexCatalog, quickSearch} from './quickSearch';
import {clearRecentSearches, useRecentSearches} from './recentSearches';
import {tx} from './tx';

/**
 * Arama penceresi: yazarken katalogdaki eşleşmeler anında çıkar, Enter tüm
 * sitelerde arar. Aşağı / yukarı ok kutu ile sonuçlar arasında gezdirir.
 */
export function SearchDialog({catalog, initialQuery, onSubmit, onPick, onClose}: {
  catalog: MediaItem[];
  /** Son arama; pencere onunla açılır. */
  initialQuery: string;
  /** Tüm sitelerde ara. */
  onSubmit: (query: string) => void;
  /** Katalogdaki eşleşmeyi aç. */
  onPick: (item: MediaItem) => void;
  /** Kapanırken kutudaki yazı. */
  onClose: (query: string) => void;
}) {
  // Yazılanlar burada durur: her tuşta bütün uygulama yeniden çizilmez.
  const [query, setQuery] = useState(initialQuery);
  const settledQuery = useDeferredValue(query);
  const t = useT();
  const recentSearches = useRecentSearches();
  // Katalog başlıkları bir kez katlanır; her tuş vuruşunda yeniden hesaplanmaz.
  const index = useMemo(() => indexCatalog(catalog), [catalog]);
  const matches = useMemo(() => quickSearch(index, settledQuery), [index, settledQuery]);
  const {listRef, handleKeyDown} = useListFocus({itemSelector: 'input, li button', hasHomeEnd: false});

  return (
    <Dialog isOpen aria-label={t('search.label')} onOpenChange={open => !open && onClose(query)} width={640} maxHeight="80dvh">
      <Layout
        content={
          <LayoutContent padding={4}>
            <VStack gap={4} ref={listRef} onKeyDown={handleKeyDown}>
              <TextInput
                label={t('search.label')}
                isLabelHidden
                type="search"
                size="lg"
                placeholder={t('search.placeholder')}
                value={query}
                onChange={setQuery}
                onEnter={() => onSubmit(query)}
                startIcon="search"
                hasClear
                hasAutoFocus
                width="100%"
              />
              {query.trim() ? (
                <List hasDividers>
                  <ListItem
                    label={tx('“{0}” için tüm sitelerde ara', query.trim())}
                    startContent={<Icon icon={MagnifyingGlass} />}
                    endContent={<Kbd keys="Enter" />}
                    onClick={() => onSubmit(query)}
                  />
                  {matches.map(item => (
                    <ListItem
                      key={item.url}
                      label={item.title}
                      description={[item.year, item.mediaType === 'series' ? tx('Dizi') : tx('Film')].filter(Boolean).join(' · ')}
                      startContent={<Icon icon={item.mediaType === 'series' ? Television : FilmSlate} />}
                      endContent={<Icon icon={CaretRight} color="secondary" />}
                      onClick={() => onPick(item)}
                    />
                  ))}
                </List>
              ) : recentSearches.length > 0 ? (
                <VStack gap={2}>
                  <HStack gap={2} vAlign="center" justify="between">
                    <Text type="supporting" color="secondary" weight="bold">
                      {t('search.recent').replace(/:$/, '')}
                    </Text>
                    <Button label={t('search.clear')} variant="ghost" size="sm" onClick={clearRecentSearches} />
                  </HStack>
                  <List density="compact">
                    {recentSearches.map(q => (
                      <ListItem
                        key={q}
                        label={q}
                        aria-label={`${t('search.label')}: ${q}`}
                        startContent={<Icon icon={ClockCounterClockwise} color="secondary" />}
                        onClick={() => onSubmit(q)}
                      />
                    ))}
                  </List>
                </VStack>
              ) : (
                <Text type="supporting" color="secondary">
                  {tx('Film ya da dizi adını yaz: katalogdaki eşleşmeler anında çıkar, Enter ile tüm sitelerde aranır.')}
                </Text>
              )}
              <HStack gap={3} vAlign="center">
                <HStack gap={1} vAlign="center">
                  <Kbd keys="up" />
                  <Kbd keys="down" />
                  <Text type="supporting" color="secondary">{tx('sonuçlarda gez')}</Text>
                </HStack>
                <HStack gap={1} vAlign="center">
                  <Kbd keys="Enter" />
                  <Text type="supporting" color="secondary">{tx('tüm sitelerde ara')}</Text>
                </HStack>
                <HStack gap={1} vAlign="center">
                  <Kbd keys="Escape" />
                  <Text type="supporting" color="secondary">{tx('kapat')}</Text>
                </HStack>
              </HStack>
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
