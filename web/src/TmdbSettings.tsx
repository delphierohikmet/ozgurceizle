import {useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {SegmentedControl, SegmentedControlItem} from '@astryxdesign/core/SegmentedControl';
import {useToast} from '@astryxdesign/core/Toast';

import {errorText} from './api';
import {hasBuiltInTmdbKey, setTmdbKey, testTmdbKey} from './artwork';
import {openSubtitlesKey, setOpenSubtitlesKey, testOpenSubtitlesKey} from './opensubtitles';
import {DEBRID_SERVICES, debridConfig, setDebrid, testDebrid} from './debrid';
import type {DebridService} from './debrid';
import {isTauriRuntime} from './webApi';
import {setYoutubeKey, testYoutubeKey, youtubeKey} from './youtube';
import {tx} from './tx';

function readStoredKey(): string {
  try {
    return localStorage.getItem('ozgurceizle:tmdb-key') ?? '';
  } catch {
    return '';
  }
}

/** API anahtarları: TMDB (görseller), YouTube (kanal listeleri), OpenSubtitles (altyazı). */
export function TmdbSettings({onClose}: {onClose: () => void}) {
  const showToast = useToast();
  const [key, setKey] = useState(readStoredKey);
  const [isChecking, setIsChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ytKey, setYtKey] = useState(youtubeKey);
  const [ytError, setYtError] = useState<string | null>(null);
  const [osKey, setOsKey] = useState(openSubtitlesKey);
  const [osError, setOsError] = useState<string | null>(null);
  const [debrid, setDebridDraft] = useState(debridConfig);
  const [debridError, setDebridError] = useState<string | null>(null);

  const saveAll = async () => {
    const trimmed = key.trim();
    // Değişmeyen anahtar yeniden sorulmaz: geçersizleşmiş bir TMDB anahtarı YouTube ayarını kilitlemesin.
    const isTmdbChanged = trimmed !== readStoredKey();
    if (trimmed && isTmdbChanged) {
      setIsChecking(true);
      const isValid = await testTmdbKey(trimmed);
      setIsChecking(false);
      if (!isValid) {
        setError(tx('TMDB bu anahtarı kabul etmedi. v3 “API Key” ya da v4 “API Read Access Token” olmalı.'));
        return;
      }
    }
    const ytTrimmed = ytKey.trim();
    if (ytTrimmed !== youtubeKey()) {
      if (ytTrimmed) {
        setIsChecking(true);
        const isValid = await testYoutubeKey(ytTrimmed);
        setIsChecking(false);
        if (!isValid) {
          setYtError(tx('YouTube bu anahtarı kabul etmedi. Google Cloud’da “YouTube Data API v3” açık olmalı.'));
          return;
        }
      }
      await setYoutubeKey(ytTrimmed);
      showToast({body: tx('YouTube anahtarı kaydedildi; liste yenilenince geçerli olur'), uniqueID: 'youtube-key'});
    }
    const osTrimmed = osKey.trim();
    if (osTrimmed !== openSubtitlesKey()) {
      if (osTrimmed) {
        setIsChecking(true);
        const problem = await testOpenSubtitlesKey(osTrimmed);
        setIsChecking(false);
        if (problem) {
          setOsError(problem);
          return;
        }
      }
      setOpenSubtitlesKey(osTrimmed);
      showToast({
        body: osTrimmed ? tx('OpenSubtitles anahtarı kaydedildi') : tx('OpenSubtitles anahtarı silindi'),
        uniqueID: 'opensubtitles-key',
      });
    }
    const saved = debridConfig();
    const debridNext = {service: debrid.service, token: debrid.token.trim()};
    if (debridNext.token !== saved.token || (debridNext.token && debridNext.service !== saved.service)) {
      if (debridNext.token) {
        setIsChecking(true);
        try {
          const account = await testDebrid(debridNext);
          if (!account.isPremium) {
            setDebridError(tx('{0} hesabında ({1}) premium üyelik yok; debrid bağlantıları açılmaz.', account.service, account.username));
            return;
          }
        } catch (e) {
          setDebridError(tx('Anahtar doğrulanamadı: {0}', errorText(e)));
          return;
        } finally {
          setIsChecking(false);
        }
      }
      await setDebrid(debridNext);
      showToast({
        body: debridNext.token ? tx('Debrid bağlandı; yeni açılan bölümlerde ek kaynaklar görünür') : tx('Debrid kapatıldı'),
        uniqueID: 'debrid-key',
      });
    }
    if (!isTmdbChanged) {
      onClose();
      return;
    }
    setTmdbKey(trimmed);
    showToast({body: trimmed ? tx('TMDB anahtarı kaydedildi') : tx('Uygulamanın kendi anahtarına dönüldü'), uniqueID: 'tmdb-key'});
    onClose();
  };

  // Enter ile art arda kaydetme aynı denetimi iki kez başlatmasın; beklenmeyen bir hata da
  // "Kaydet" düğmesini sonsuza dek yükleniyor durumunda bırakmasın.
  const save = async () => {
    if (isChecking) return;
    try {
      await saveAll();
    } catch (e) {
      showToast({body: tx('Kaydedilemedi: {0}', errorText(e)), uniqueID: 'api-keys-error'});
    } finally {
      setIsChecking(false);
    }
  };

  return (
    <Dialog isOpen purpose="form" onOpenChange={open => !open && onClose()} width={520}>
      <Layout
        header={<DialogHeader title={tx('API anahtarları')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Text color="secondary">
                {tx('Kartlardaki yatay görseller ve logolar TMDB’den gelir. themoviedb.org’da ücretsiz hesap açıp Ayarlar → API sayfasından anahtar alabilirsin.')}
                {hasBuiltInTmdbKey()
                  ? tx(' Uygulamanın kendi anahtarı var; burayı boş bırakırsan o kullanılır.')
                  : tx(' Anahtar girilmezse kartlarda afiş gösterilir.')}
              </Text>
              <TextInput
                label={tx('TMDB API anahtarı')}
                placeholder={tx('v3 API Key ya da v4 Read Access Token')}
                value={key}
                onChange={v => {
                  setKey(v);
                  setError(null);
                }}
                onEnter={() => void save()}
                hasClear
                status={error ? {type: 'error', message: error} : undefined}
              />
              <Text color="secondary">
                {tx('Resmî YouTube kanallarından (Arzu Film, TRT Arşiv…) anahtarsız yalnızca en çok izlenen ve en son yüklenen 15’er video gelir. Google Cloud’dan alınan ücretsiz bir “YouTube Data API v3” anahtarıyla kanal başına yüzlerce video listelenir.')}
              </Text>
              <TextInput
                label={tx('YouTube Data API anahtarı (isteğe bağlı)')}
                placeholder="AIza…"
                value={ytKey}
                onChange={v => {
                  setYtKey(v);
                  setYtError(null);
                }}
                onEnter={() => void save()}
                hasClear
                status={ytError ? {type: 'error', message: ytError} : undefined}
              />
              {isTauriRuntime() && (
                <>
                  <Text color="secondary">
                    {tx('Debrid hesabın varsa sitelerdeki Streamtape, DoodStream, Voe gibi barındırıcı bağlantıları doğrudan, hızlı bir dosyaya çevrilir ve kaynak listesine ek seçenek olarak gelir. Anahtar yalnızca seçtiğin hizmete gönderilir. Anahtarı')} {DEBRID_SERVICES.find(s => s.value === debrid.service)?.keyUrl} {tx('sayfasından alabilirsin.')}
                  </Text>
                  <SegmentedControl
                    label={tx('Debrid hizmeti')}
                    value={debrid.service}
                    onChange={v => {
                      setDebridDraft(d => ({...d, service: v as DebridService}));
                      setDebridError(null);
                    }}
                    layout="fill">
                    {DEBRID_SERVICES.map(s => (
                      <SegmentedControlItem key={s.value} value={s.value} label={s.label} />
                    ))}
                  </SegmentedControl>
                  <TextInput
                    label={tx('Debrid API anahtarı (isteğe bağlı)')}
                    type="password"
                    value={debrid.token}
                    onChange={v => {
                      setDebridDraft(d => ({...d, token: v}));
                      setDebridError(null);
                    }}
                    onEnter={() => void save()}
                    hasClear
                    status={debridError ? {type: 'error', message: debridError} : undefined}
                  />
                  <Text color="secondary">
                    {tx('Oynatıcının altyazı menüsündeki “İnternetten bul” OpenSubtitles’tan altyazı indirir (önce Türkçe). opensubtitles.com’da ücretsiz hesap açıp “API Consumers” sayfasından anahtar alabilirsin. Ücretsiz anahtarla günde birkaç indirme yapılabilir.')}
                  </Text>
                  <TextInput
                    label={tx('OpenSubtitles API anahtarı (isteğe bağlı)')}
                    value={osKey}
                    onChange={v => {
                      setOsKey(v);
                      setOsError(null);
                    }}
                    onEnter={() => void save()}
                    hasClear
                    status={osError ? {type: 'error', message: osError} : undefined}
                  />
                </>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              <Button label={tx('Vazgeç')} variant="ghost" onClick={onClose} />
              <Button label={tx('Kaydet')} variant="primary" isLoading={isChecking} onClick={() => void save()} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
