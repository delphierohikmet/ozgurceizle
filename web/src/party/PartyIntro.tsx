import {Card} from '@astryxdesign/core/Card';
import {Grid} from '@astryxdesign/core/Grid';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Icon} from '@astryxdesign/core/Icon';
import {Token} from '@astryxdesign/core/Token';
import {Divider} from '@astryxdesign/core/Divider';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  ChatCircleText,
  DeviceMobile,
  LinkSimple,
  Microphone,
  Monitor,
  YoutubeLogo,
} from '@phosphor-icons/react';
import type {Icon as PhosphorIcon} from '@phosphor-icons/react';

import {WATCH_TOGETHER_URL} from '../watchTogether';
import {tx} from '../tx';

/**
 * Ayarlar → Birlikte İzle: birlikteizlee.com'un tanıtımı. Uygulamanın içinde
 * oda yok; buradaki her söz sitenin kendi sayfalarında yazanlara dayanır.
 */

function Feature({icon, title, children}: {icon: PhosphorIcon; title: string; children: string}) {
  return (
    <Card padding={4}>
      <VStack gap={2}>
        <HStack gap={2} vAlign="center">
          <Icon icon={icon} size="lg" color="accent" />
          <Heading level={4}>{title}</Heading>
        </HStack>
        <Text color="secondary">{children}</Text>
      </VStack>
    </Card>
  );
}

function Step({n, title, children}: {n: number; title: string; children: string}) {
  return (
    <HStack gap={3} vAlign="start">
      <Token label={String(n)} color="red" />
      <StackItem size="fill">
        <VStack gap={1}>
          <Text weight="semibold">{title}</Text>
          <Text color="secondary">{children}</Text>
        </VStack>
      </StackItem>
    </HStack>
  );
}

function Question({q, children}: {q: string; children: string}) {
  return (
    <VStack gap={1}>
      <Text weight="semibold">{q}</Text>
      <Text color="secondary">{children}</Text>
    </VStack>
  );
}

const SITE = WATCH_TOGETHER_URL.replace(/^https:\/\/|\/$/g, '');

export function PartyIntro({onStart}: {onStart: () => void}) {
  return (
    <VStack gap={6}>
      {/* Giriş */}
      <VStack gap={3}>
        <HStack gap={2} wrap="wrap">
          <Token label={tx('Ücretsiz')} color="green" />
          <Token label={tx('Kurulum yok')} />
          <Token label={SITE} />
        </HStack>
        <Heading level={2}>{tx('Arkadaşınla aynı anda izle.')}</Heading>
        <Text color="secondary">
          {tx('Birlikte İzle, {0} adresinde çalışan bir izleme odası. Odayı açıp bağlantısını gönderiyorsun; ', SITE) +
            tx('arkadaşın tarayıcıdan katılıyor. Biri durdurduğunda, sardığında ya da oynattığında herkeste aynı anda ') +
            tx('oluyor. Ayrı şehirlerde olsanız da aynı koltuktaymış gibi.')}
        </Text>
        <HStack gap={2} wrap="wrap">
          <Button label={tx('{0}\'u aç', SITE)} variant="primary" size="lg" icon={<Icon icon={ArrowSquareOut} />} onClick={onStart} />
        </HStack>
      </VStack>

      <Divider />

      {/* Neler var */}
      <VStack gap={3}>
        <Heading level={3}>{tx('Odada neler var')}</Heading>
        <Grid columns={{minWidth: 240}} gap={3}>
          <Feature icon={ArrowsClockwise} title={tx('Kendiliğinden eşitleme')}>
            {tx('Oynatma konumları düzenli karşılaştırılır; geride kalan sessizce hizalanır. "3, 2, 1, bas" sayımı yok.')}
          </Feature>
          <Feature icon={YoutubeLogo} title="YouTube">
            {tx('Odanın içinden ara ya da bağlantı yapıştır. Shorts ve canlı yayınlar da olur, Premium gerekmez.')}
          </Feature>
          <Feature icon={Monitor} title={tx('Ekran paylaşımı')}>
            {tx('Bir sekmeyi, pencereyi ya da tüm ekranı sesiyle yayınla. Bilgisayarda Chrome veya Edge ile.')}
          </Feature>
          <Feature icon={LinkSimple} title={tx('Kendi bağlantın')}>
            {tx('Erişimin olan bir MP4, HLS ya da M3U8 bağlantısını ekle; herkes kendi tarafında oynatır.')}
          </Feature>
          <Feature icon={Microphone} title={tx('Sesli sohbet ve kamera')}>
            {tx('Aynı anda 8 kişiye kadar sesli konuşun, isteyen kamerasını açsın.')}
          </Feature>
          <Feature icon={ChatCircleText} title={tx('Sohbet ve tepkiler')}>
            {tx('Yazılı sohbet ve videonun üstünde anlık tepkiler. Bir odada 12 kişiye kadar.')}
          </Feature>
        </Grid>
      </VStack>

      <Divider />

      {/* Nasıl */}
      <VStack gap={4}>
        <Heading level={3}>{tx('Üç adımda başla')}</Heading>
        <Step n={1} title={tx('Odayı aç')}>
          {tx('{0}\'da ücretsiz hesabınla giriş yap ve "Oda oluştur"a bas. Oda birkaç saniyede hazır.', SITE)}
        </Step>
        <Step n={2} title={tx('Bağlantıyı gönder')}>
          {tx('WhatsApp, Instagram, Discord ya da SMS ile at. Tıklayan tarayıcıdan odaya girer, uygulama gerekmez.')}
        </Step>
        <Step n={3} title={tx('Seç ve izle')}>
          {tx('YouTube\'dan bir video seç, ekranını paylaş ya da bağlantı yapıştır. Biri durdurunca herkeste durur.')}
        </Step>
      </VStack>

      <Divider />

      {/* Sorular */}
      <VStack gap={4}>
        <Heading level={3}>{tx('Sık sorulanlar')}</Heading>
        <Question q={tx('Para ödemem gerekiyor mu?')}>
          {tx('Hayır. Oda açmak ve katılmak ücretsiz; oda açmak için ücretsiz bir hesap yeter, kart istenmez.')}
        </Question>
        <Question q={tx('Telefondan olur mu?')}>
          {tx('Olur. Telefon, tablet ve bilgisayarda tarayıcıdan çalışır. Telefonlar izleyebilir ama ekran yayını başlatamaz.')}
        </Question>
        <Question q={tx('Netflix ya da Disney+ ekran paylaşımında neden siyah?')}>
          {tx('Bu platformlar içeriklerini korumalı (DRM) gösterir; ekran paylaşımında görüntü çoğunlukla siyah görünür. Bu sitenin değil, platformun koruması.')}
        </Question>
        <Question q={tx('Özgürce İzle\'deki bir filmi oradan izleyebilir miyim?')}>
          {tx('Bir filmin sayfasındaki "Birlikte izle" düğmesi siteyi o filmin adıyla yeni bir odaya açar. Site video barındırmaz; izleyeceğin kaynağı sen seçersin.')}
        </Question>
      </VStack>

      <Card padding={4}>
        <HStack gap={3} vAlign="center" wrap="wrap">
          <Icon icon={DeviceMobile} size="lg" color="accent" />
          <StackItem size="fill">
            <Text>{tx('Bu akşam birlikte bir şey izleyin.')}</Text>
          </StackItem>
          <Button label={tx('Odayı aç')} variant="primary" icon={<Icon icon={ArrowSquareOut} />} onClick={onStart} />
        </HStack>
      </Card>
    </VStack>
  );
}
