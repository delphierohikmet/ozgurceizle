import {DropdownMenu} from '@astryxdesign/core/DropdownMenu';
import {IconButton} from '@astryxdesign/core/IconButton';
import {ThumbsDown, ThumbsUp} from '@phosphor-icons/react';
import type {DropdownMenuOption} from '@astryxdesign/core/DropdownMenu';

import type {MediaItem} from './api';
import {forgetEntry, historyKey, markWatched, unmarkEpisodes, useHistoryEntry} from './history';
import {setTaste, useTaste} from './tastes';
import {tx} from './tx';

/** İçerik sayfasında: izlendi işaretle, işareti kaldır, geçmişten sil. */
export function WatchedMenu({item}: {item: MediaItem}) {
  const entry = useHistoryEntry(item);
  const isSeries = item.mediaType === 'series';
  const items: DropdownMenuOption[] = [
    {
      id: 'mark',
      label: isSeries ? tx('Bütün bölümleri izlendi işaretle') : tx('İzlendi olarak işaretle'),
      onClick: () => markWatched(item),
    },
  ];
  if (entry) {
    if (isSeries && item.episodes.length > 0) {
      items.push({id: 'unmark', label: tx('Bölüm işaretlerini kaldır'), onClick: () => unmarkEpisodes(item, item.episodes)});
    }
    items.push({type: 'divider'});
    items.push({
      id: 'forget',
      label: tx('Geçmişten kaldır'),
      variant: 'destructive',
      onClick: () => forgetEntry(historyKey(item)),
    });
  }
  return <DropdownMenu button={{label: entry?.finished ? tx('İzlendi') : tx('İzleme durumu'), variant: 'secondary'}} items={items} />;
}

/** Beğendim / beğenmedim: "Sana özel" önerileri ve robotu besler. */
export function TasteButtons({item}: {item: MediaItem}) {
  const taste = useTaste(item);
  return (
    <>
      <IconButton
        label={taste === 'like' ? tx('Beğenmekten vazgeç') : tx('Beğendim')}
        tooltip={tx('Beğendim')}
        variant={taste === 'like' ? 'primary' : 'secondary'}
        icon={<ThumbsUp weight={taste === 'like' ? 'fill' : 'regular'} />}
        onClick={() => setTaste(item, taste === 'like' ? null : 'like')}
      />
      <IconButton
        label={taste === 'dislike' ? tx('Vazgeç') : tx('Beğenmedim')}
        tooltip={tx('Beğenmedim (benzerleri daha az önerilir)')}
        variant={taste === 'dislike' ? 'primary' : 'secondary'}
        icon={<ThumbsDown weight={taste === 'dislike' ? 'fill' : 'regular'} />}
        onClick={() => setTaste(item, taste === 'dislike' ? null : 'dislike')}
      />
    </>
  );
}
