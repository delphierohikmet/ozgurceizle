import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Token} from '@astryxdesign/core/Token';
import {Divider} from '@astryxdesign/core/Divider';

import {usePanicShortcut} from './panic';
import {tx} from './tx';

const PLAYER: [string, string][] = [
  [tx('Boşluk / K'), tx('Oynat / duraklat')],
  ['← / →', tx('5 saniye geri / ileri')],
  ['J / L', tx('10 saniye geri / ileri')],
  ['↑ / ↓', tx('Sesi aç / kıs; %100 üstünde yükseltir')],
  ['M', tx('Sesi kapat')],
  ['F', tx('Tam ekran')],
  ['P', tx('Mini pencere')],
  ['C', tx('Altyazıyı aç / kapat')],
  ['G / H', tx('Altyazıyı 0,1 sn öne al / geciktir')],
  ['0–9', tx('Videonun o yüzdesine atla')],
  ['< / >', tx('Oynatma hızını azalt / artır')],
  [', / .', tx('Bir kare geri / ileri (durdurur)')],
  ['B', tx('A-B tekrar: başı, sonu, kapat')],
  ['S', tx('Ekran görüntüsünü panoya kopyala')],
  ['Page Up / Down', tx('Canlı TV: önceki / sonraki kanal')],
];

/** "?" ile açılan kısayol listesi. */
export function ShortcutsDialog({onClose}: {onClose: () => void}) {
  const panic = usePanicShortcut();
  const general: [string, string][] = [
    ['/', tx('Ara')],
    ['?', tx('Bu liste')],
    ...(panic.isAvailable && panic.shortcut ? [[panic.shortcut, tx('Panik tuşu: uygulamayı gizle')] as [string, string]] : []),
  ];
  const section = (title: string, rows: [string, string][]) => (
    <VStack gap={2}>
      <Heading level={3}>{title}</Heading>
      {rows.map(([keys, what]) => (
        <HStack key={keys} gap={3} vAlign="center">
          <StackItem size="fill">
            <Text>{what}</Text>
          </StackItem>
          {/* Dar ekranda açıklama alt satıra iner, tuş adı kırpılmaz. */}
          <StackItem style={{flexShrink: 0}}>
            <Token label={keys} size="sm" />
          </StackItem>
        </HStack>
      ))}
    </VStack>
  );
  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={460}>
      <Layout
        header={<DialogHeader title={tx('Klavye kısayolları')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent
            padding={4}
            role="region"
            label={tx('Klavye kısayolları')}
            // İçinde düğme yok: küçük pencerede klavyeyle kaydırılabilsin.
            ref={element => {
              if (element) element.tabIndex = 0;
            }}>
            <VStack gap={5}>
              {section(tx('Genel'), general)}
              <Divider />
              {section(tx('Oynatıcı'), PLAYER)}
            </VStack>
          </LayoutContent>
        }
      />
    </Dialog>
  );
}
