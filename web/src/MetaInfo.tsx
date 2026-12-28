import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';

import type {MediaItem} from './api';
import {durationLabel, useMeta} from './meta';
import {tx} from './tx';

/**
 * Genres, runtime, director, cast and plot of a title, read from the sites'
 * pages (meta.ts). Renders nothing until something is known.
 */
export function MetaInfo({item, showDescription = true}: {item: MediaItem; showDescription?: boolean}) {
  const meta = useMeta(item);
  if (!meta) return null;
  const duration = durationLabel(meta.durationMin);
  const description = item.description || meta.description;
  const hasAny = meta.genres.length > 0 || duration || meta.directors.length > 0 || meta.cast.length > 0;
  if (!hasAny && !(showDescription && description)) return null;
  return (
    <VStack gap={2}>
      {(meta.genres.length > 0 || duration) && (
        <HStack gap={1} wrap="wrap">
          {meta.genres.map(g => (
            <Token key={g} label={tx(g)} size="sm" />
          ))}
          {duration && <Token label={duration} size="sm" color="blue" />}
        </HStack>
      )}
      {showDescription && description && (
        <Text color="secondary" maxLines={4}>
          {description}
        </Text>
      )}
      {meta.directors.length > 0 && (
        <Text type="supporting" color="secondary" maxLines={1}>
          {tx('Yönetmen: {0}', meta.directors.join(', '))}
        </Text>
      )}
      {meta.cast.length > 0 && (
        <Text type="supporting" color="secondary" maxLines={2}>
          {tx('Oyuncular: {0}', meta.cast.slice(0, 6).join(', '))}
        </Text>
      )}
    </VStack>
  );
}
