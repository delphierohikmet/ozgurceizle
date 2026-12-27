import {memo, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Broadcast, X} from '@phosphor-icons/react';

import type {LiveChannel} from '../api';
import {clockLabel, useNowNext} from '../liveChannels';
import {fold} from '../robot';
import {tx} from '../tx';
import {moveRow, moveTab} from './panelKeys';
import styles from './episodes.module.css';

/** Çok büyük listelerde bir grupta en çok bu kadar satır çizilir. */
const MAX_ROWS = 400;
/** Kısa listede arama kutusu yer kaplamasın. */
const SEARCH_FROM = 15;
/** Son seçilen kanal grubu; panel yeniden açılınca aynı grupla başlar. */
const GROUP_KEY = 'ozgurce.player.channelGroup';

function readGroup(): string {
  try {
    return window.localStorage.getItem(GROUP_KEY) || 'all';
  } catch {
    return 'all';
  }
}

function saveGroup(group: string) {
  try {
    if (group === 'all') window.localStorage.removeItem(GROUP_KEY);
    else window.localStorage.setItem(GROUP_KEY, group);
  } catch {
    /* depolama kapalı */
  }
}

/** Satırlar memo'lu: oynatıcı yeniden çizildiğinde yüzlerce kanalın rehberi yeniden okunmaz. */
const ChannelRow = memo(function ChannelRow({
  channel,
  number,
  isCurrent,
  rowRef,
  onSelect,
}: {
  channel: LiveChannel;
  number: number;
  isCurrent: boolean;
  rowRef?: React.Ref<HTMLButtonElement>;
  onSelect: (channel: LiveChannel, isCurrent: boolean) => void;
}) {
  const guide = useNowNext(channel.id);
  const [logoFailed, setLogoFailed] = useState(false);
  return (
    <button ref={rowRef} type="button" className={styles.row} aria-current={isCurrent || undefined} title={channel.name} onClick={() => onSelect(channel, isCurrent)}>
      <span className={`${styles.still} ${styles.logoBox}`}>
        {channel.logo && !logoFailed ? (
          <img src={channel.logo} alt="" loading="lazy" decoding="async" onError={() => setLogoFailed(true)} />
        ) : (
          <Broadcast aria-hidden="true" />
        )}
      </span>
      <span className={styles.text}>
        <span className={styles.name}>
          {channel.chno ?? number}. {channel.name}
        </span>
        {isCurrent && <span className={styles.now}>{tx('Şu an açık')}</span>}
        {guide?.now && <span className={styles.overview}>{guide.now.title}</span>}
        {guide?.next && (
          <span className={styles.overview}>
            {tx('Sonra')} {clockLabel(guide.next.start)} · {guide.next.title}
          </span>
        )}
      </span>
    </button>
  );
});

/**
 * Canlı yayında oynatıcının sağında açılan kanal listesi: grup sekmeleri ve
 * kanallar (yayın rehberi varsa şimdi / sonra). Yayın arkada sürer.
 */
export function ChannelsPanel({
  channels,
  current,
  onSelect,
  onClose,
}: {
  channels: LiveChannel[];
  current: LiveChannel | null;
  onSelect: (channel: LiveChannel) => void;
  onClose: () => void;
}) {
  const groups = useMemo(() => [...new Set(channels.map(c => c.group).filter(Boolean))], [channels]);
  const [group, setGroupState] = useState<string>(readGroup);
  const setGroup = useCallback((next: string) => {
    setGroupState(next);
    saveGroup(next);
  }, []);
  // Hatırlanan grup bu listede yoksa (başka liste / kaynak) tümü gösterilir.
  const activeGroup = groups.length > 1 && groups.includes(group) ? group : 'all';
  const [query, setQuery] = useState('');
  const needle = fold(query.trim());
  const rows = useMemo(() => {
    // Ararken gruba bakılmaz: kanalın hangi grupta olduğunu bilmek gerekmesin.
    const found = channels
      .map((channel, index) => ({channel, number: index + 1}))
      .filter(({channel, number}) =>
        needle
          ? fold(channel.name).includes(needle) || String(channel.chno ?? number) === needle
          : activeGroup === 'all' || channel.group === activeGroup,
      );
    if (found.length <= MAX_ROWS) return found;
    // Açık kanal kesilen kısımda kalmasın: pencere onun çevresinden alınır.
    const at = current ? found.findIndex(({channel}) => channel.id === current.id && channel.url === current.url) : -1;
    const start = Math.min(Math.max(0, at - MAX_ROWS / 2), found.length - MAX_ROWS);
    return found.slice(start, start + MAX_ROWS);
  }, [channels, activeGroup, needle, current]);

  const currentRow = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    currentRow.current?.scrollIntoView({block: 'center'});
    currentRow.current?.focus();
  }, [activeGroup]);
  // Açık kanal listede yoksa (kumanda/klavye) odak ilk kanala otursun; panelin arkasında kalmasın.
  useEffect(() => {
    if (!currentRow.current) listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, []);
  const selectRow = useCallback(
    (channel: LiveChannel, isCurrent: boolean) => (isCurrent ? onClose() : onSelect(channel)),
    [onClose, onSelect],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (query) setQuery('');
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose, query]);

  return (
    <div className={styles.panel} role="dialog" aria-label={tx('Kanallar')}>
      <div className={styles.header}>
        <strong>{tx('Kanallar')}</strong>
        <IconButton label={tx('Kanal listesini kapat')} tooltip={tx('Kapat (Esc)')} variant="ghost" icon={<Icon icon={X} />} onClick={onClose} />
      </div>
      {channels.length > SEARCH_FROM && (
        <div className={styles.search}>
          <TextInput
            type="search"
            size="sm"
            label={tx('Kanal ara')}
            isLabelHidden
            placeholder={tx('Kanal ara')}
            startIcon="search"
            hasClear
            value={query}
            onChange={setQuery}
            onEnter={() => rows[0] && selectRow(rows[0].channel, false)}
          />
        </div>
      )}
      {groups.length > 1 && !needle && (
        <div className={styles.seasons} role="tablist" aria-label={tx('Grup')} onKeyDown={moveTab}>
          {['all', ...groups].map(g => (
            <button key={g} type="button" role="tab" className={styles.season} aria-selected={g === activeGroup} onClick={() => setGroup(g)}>
              {g === 'all' ? tx('Tümü') : tx(g)}
            </button>
          ))}
        </div>
      )}
      <div ref={listRef} className={styles.list} onKeyDown={moveRow}>
        {rows.length === 0 && <span className={styles.overview}>{needle ? tx('Bu adla kanal bulunamadı') : tx('Bu grupta kanal yok')}</span>}
        {rows.map(({channel, number}) => {
          const isCurrent = Boolean(current && channel.id === current.id && channel.url === current.url);
          return (
            <ChannelRow
              key={channel.id + channel.url}
              channel={channel}
              number={number}
              isCurrent={isCurrent}
              rowRef={isCurrent ? currentRow : undefined}
              onSelect={selectRow}
            />
          );
        })}
      </div>
    </div>
  );
}
