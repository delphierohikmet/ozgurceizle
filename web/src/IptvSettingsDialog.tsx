import {useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Card} from '@astryxdesign/core/Card';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {IconButton} from '@astryxdesign/core/IconButton';
import {Icon} from '@astryxdesign/core/Icon';
import {List, ListItem} from '@astryxdesign/core/List';
import {Switch} from '@astryxdesign/core/Switch';
import {TextInput} from '@astryxdesign/core/TextInput';
import {TextArea} from '@astryxdesign/core/TextArea';
import {SegmentedControl, SegmentedControlItem} from '@astryxdesign/core/SegmentedControl';
import {Spinner} from '@astryxdesign/core/Spinner';
import {Banner} from '@astryxdesign/core/Banner';
import {Broadcast, Key, ListBullets, PencilSimple, Trash} from '@phosphor-icons/react';

import {
  newListId,
  removeList,
  saveList,
  setGroupHidden,
  setPublicEpgUrl,
  setShowPublic,
  useIptvConfig,
} from './iptvStore';
import type {IptvListConfig} from './iptvStore';
import {PUBLIC_SOURCE, dropSource, reloadSource, useEpgErrors, useLiveState} from './liveChannels';
import {tx, uiLocale} from './tx';

type Mode = 'url' | 'text' | 'xtream';

/** Yapıştırılan liste cihazda saklanır; çok büyük metin localStorage'ı doldurur. */
const MAX_TEXT = 1_500_000;

interface Draft {
  id: string | null;
  mode: Mode;
  name: string;
  url: string;
  text: string;
  server: string;
  username: string;
  password: string;
  epgUrl: string;
}

const EMPTY: Draft = {id: null, mode: 'url', name: '', url: '', text: '', server: '', username: '', password: '', epgUrl: ''};

function toDraft(list: IptvListConfig): Draft {
  return list.kind === 'm3u'
    ? {...EMPTY, id: list.id, mode: list.url ? 'url' : 'text', name: list.name, url: list.url, text: list.text, epgUrl: list.epgUrl}
    : {
        ...EMPTY,
        id: list.id,
        mode: 'xtream',
        name: list.name,
        server: list.server,
        username: list.username,
        password: list.password,
        epgUrl: list.epgUrl,
      };
}

function draftError(d: Draft): string | null {
  if (d.mode === 'url' && !/^https?:\/\/\S+$/i.test(d.url.trim())) return tx('Adres http:// ya da https:// ile başlamalı.');
  if (d.mode === 'text' && !d.text.includes('#EXTINF')) return tx('Yapıştırdığın metin bir M3U listesi gibi görünmüyor.');
  if (d.mode === 'text' && d.text.length > MAX_TEXT) return tx('Liste çok uzun; adresiyle eklemeyi dene.');
  if (d.mode === 'xtream' && (!d.server.trim() || !d.username.trim() || !d.password)) return tx('Sunucu, kullanıcı adı ve şifre gerekli.');
  if (d.epgUrl.trim() && !/^https?:\/\/\S+$/i.test(d.epgUrl.trim())) return tx('Rehber adresi http:// ya da https:// ile başlamalı.');
  return null;
}

function fromDraft(d: Draft): IptvListConfig {
  const id = d.id ?? newListId();
  const fallbackName = d.mode === 'xtream' ? d.server.replace(/^https?:\/\//i, '') : tx('Listem');
  const name = d.name.trim() || fallbackName;
  return d.mode === 'xtream'
    ? {id, name, kind: 'xtream', server: d.server.trim(), username: d.username.trim(), password: d.password, epgUrl: d.epgUrl.trim()}
    : {
        id,
        name,
        kind: 'm3u',
        url: d.mode === 'url' ? d.url.trim() : '',
        text: d.mode === 'text' ? d.text : '',
        epgUrl: d.epgUrl.trim(),
      };
}

function dateLabel(unix: number): string {
  return new Date(unix * 1000).toLocaleDateString(uiLocale(), {day: 'numeric', month: 'long', year: 'numeric'});
}

function ListEditor({initial, onDone}: {initial: Draft; onDone: () => void}) {
  const [d, setD] = useState(initial);
  const [hasTried, setHasTried] = useState(false);
  const patch = (p: Partial<Draft>) => setD(prev => ({...prev, ...p}));
  const error = draftError(d);

  const submit = () => {
    setHasTried(true);
    if (error) return;
    const list = fromDraft(d);
    saveList(list);
    reloadSource(list.id);
    onDone();
  };

  return (
    <Card padding={4}>
      <VStack gap={4}>
        <Heading level={3}>{d.id ? tx('Listeyi düzenle') : tx('Liste ekle')}</Heading>
        <SegmentedControl label={tx('Liste türü')} value={d.mode} onChange={v => patch({mode: v as Mode})} layout="fill">
          <SegmentedControlItem value="url" label={tx('M3U adresi')} />
          <SegmentedControlItem value="text" label={tx('M3U metni')} />
          <SegmentedControlItem value="xtream" label="Xtream Codes" />
        </SegmentedControl>
        <TextInput label={tx('Ad')} isOptional placeholder={tx('Örn. Evdeki abonelik')} value={d.name} onChange={v => patch({name: v})} />
        {d.mode === 'url' && (
          <TextInput
            label={tx('Liste adresi')}
            type="url"
            placeholder={tx('https://…/liste.m3u')}
            value={d.url}
            onChange={v => patch({url: v})}
          />
        )}
        {d.mode === 'text' && (
          <TextArea
            label={tx('Liste metni')}
            description={tx('#EXTM3U ile başlayan listeyi buraya yapıştır.')}
            rows={6}
            hasSpellCheck={false}
            value={d.text}
            onChange={v => patch({text: v})}
          />
        )}
        {d.mode === 'xtream' && (
          <VStack gap={3}>
            <TextInput
              label={tx('Sunucu')}
              type="url"
              placeholder="http://sunucu.adresi:8080"
              value={d.server}
              onChange={v => patch({server: v})}
            />
            <TextInput label={tx('Kullanıcı adı')} value={d.username} onChange={v => patch({username: v})} />
            <TextInput label={tx('Şifre')} type="password" value={d.password} onChange={v => patch({password: v})} />
            <Text type="supporting" color="secondary">
              {tx('Bilgilerin yalnızca bu cihazda saklanır ve yalnızca kendi sunucuna gönderilir.')}
            </Text>
          </VStack>
        )}
        <TextInput
          label={tx('Yayın rehberi adresi')}
          isOptional
          description={
            d.mode === 'xtream'
              ? tx('Boş bırakırsan sunucunun kendi rehberi kullanılır.')
              : tx('XMLTV (.xml ya da .xml.gz). Boş bırakırsan listedeki url-tvg kullanılır.')
          }
          type="url"
          placeholder={tx('https://…/rehber.xml.gz')}
          value={d.epgUrl}
          onChange={v => patch({epgUrl: v})}
        />
        {hasTried && error && <Banner status="error" title={error} collapsible={false} />}
        <HStack gap={2} hAlign="end">
          <Button label={tx('Vazgeç')} variant="ghost" onClick={onDone} />
          <Button label={d.id ? tx('Kaydet') : tx('Ekle')} variant="primary" onClick={submit} />
        </HStack>
      </VStack>
    </Card>
  );
}

/** "IPTV listeleri": the user's own M3U / Xtream lists, guide addresses, hidden groups. */
export function IptvSettingsDialog({onClose}: {onClose: () => void}) {
  const config = useIptvConfig();
  const live = useLiveState();
  const epgErrors = useEpgErrors();
  const [editing, setEditing] = useState<Draft | null>(config.lists.length === 0 ? EMPTY : null);
  const [publicEpg, setPublicEpg] = useState(config.publicEpgUrl);

  const status = (id: string): string => {
    if (live.loading.includes(id)) return tx('Yükleniyor…');
    if (live.errors[id]) return tx('Açılmadı: {0}', live.errors[id]);
    const part = live.parts[id];
    if (!part) return '';
    const bits = [tx('{0} kanal', part.channels.length)];
    if (part.account?.expiresAt) bits.push(tx('bitiş {0}', dateLabel(part.account.expiresAt)));
    if (part.account?.maxConnections) bits.push(tx('aynı anda {0} ekran', part.account.maxConnections));
    if (part.epgUrl && epgErrors[part.epgUrl]) bits.push(tx('rehber açılmadı'));
    else if (part.epgUrl) bits.push(tx('rehber var'));
    return bits.join(' • ');
  };

  const describe = (l: IptvListConfig): string =>
    l.kind === 'xtream' ? `Xtream • ${l.server.replace(/^https?:\/\//i, '')}` : l.url ? l.url : tx('Yapıştırılan liste');

  return (
    <Dialog isOpen purpose="form" onOpenChange={open => !open && onClose()} width={640} maxHeight="88dvh">
      <Layout
        header={
          <DialogHeader
            title={tx('IPTV listeleri')}
            subtitle={tx('Kendi aboneliğinin listesini ekle; uygulama kanal dağıtmaz.')}
            onOpenChange={open => !open && onClose()}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={6}>
              <VStack gap={3}>
                <Heading level={3}>{tx('Listelerin')}</Heading>
                {config.lists.length > 0 && (
                  <List hasDividers density="compact">
                    {config.lists.map(l => (
                      <ListItem
                        key={l.id}
                        label={l.name}
                        description={
                          <VStack gap={0}>
                            <Text type="supporting" color="secondary" maxLines={1}>
                              {describe(l)}
                            </Text>
                            {status(l.id) && (
                              <Text type="supporting" color={live.errors[l.id] ? 'primary' : 'secondary'} maxLines={2}>
                                {status(l.id)}
                              </Text>
                            )}
                          </VStack>
                        }
                        startContent={
                          live.loading.includes(l.id) ? (
                            <Spinner size="md" />
                          ) : (
                            <Icon icon={l.kind === 'xtream' ? Key : ListBullets} />
                          )
                        }
                        endContent={
                          <HStack gap={1}>
                            <IconButton
                              label={tx('"{0}" listesini düzenle', l.name)}
                              tooltip={tx('Düzenle')}
                              variant="ghost"
                              size="sm"
                              icon={<Icon icon={PencilSimple} />}
                              onClick={() => setEditing(toDraft(l))}
                            />
                            <IconButton
                              label={tx('"{0}" listesini sil', l.name)}
                              tooltip={tx('Sil')}
                              variant="ghost"
                              size="sm"
                              icon={<Icon icon={Trash} />}
                              onClick={() => {
                                removeList(l.id);
                                dropSource(l.id);
                              }}
                            />
                          </HStack>
                        }
                      />
                    ))}
                  </List>
                )}
                {editing ? (
                  <ListEditor key={editing.id ?? 'new'} initial={editing} onDone={() => setEditing(null)} />
                ) : (
                  <HStack>
                    <Button label={tx('Liste ekle')} variant="secondary" onClick={() => setEditing(EMPTY)} />
                  </HStack>
                )}
              </VStack>

              <VStack gap={3}>
                <Heading level={3}>{tx('Herkese açık kanallar')}</Heading>
                <Switch
                  label={tx('iptv-org listesini göster')}
                  description={tx('Şifresiz yayın yapan Türkçe kanallar; açılabilenler denetlenir.')}
                  value={config.showPublic}
                  onChange={on => {
                    setShowPublic(on);
                    if (on) reloadSource(PUBLIC_SOURCE, false);
                    else dropSource(PUBLIC_SOURCE);
                  }}
                />
                {config.showPublic && (
                  <HStack gap={2} vAlign="end">
                    <StackItem size="fill">
                      <TextInput
                        label={tx('Yayın rehberi adresi')}
                        isOptional
                        type="url"
                        placeholder={tx('https://…/rehber.xml.gz')}
                        value={publicEpg}
                        onChange={setPublicEpg}
                        width="100%"
                      />
                    </StackItem>
                    <Button
                      label={tx('Kaydet')}
                      variant="secondary"
                      isDisabled={publicEpg.trim() === config.publicEpgUrl}
                      onClick={() => {
                        setPublicEpgUrl(publicEpg);
                        reloadSource(PUBLIC_SOURCE, false);
                      }}
                    />
                  </HStack>
                )}
              </VStack>

              {config.hiddenGroups.length > 0 && (
                <VStack gap={3}>
                  <Heading level={3}>{tx('Gizlenen gruplar')}</Heading>
                  <List hasDividers density="compact">
                    {config.hiddenGroups.map(g => (
                      <ListItem
                        key={g}
                        label={g}
                        startContent={<Icon icon={Broadcast} />}
                        endContent={<Button label={tx('Göster')} variant="ghost" size="sm" onClick={() => setGroupHidden(g, false)} />}
                      />
                    ))}
                  </List>
                </VStack>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={tx('Tamam')} variant="primary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
