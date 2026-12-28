import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';

import {TvPageSetup} from './CastDialog';
import {tx} from './tx';

/** Settings → "Televizyona gönderme": the two ways and the TV page switch. */
export function TvPageDialog({onClose}: {onClose: () => void}) {
  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={560}>
      <Layout
        header={<DialogHeader title={tx('Televizyona gönderme')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Text color="secondary">
                {tx('Bir film açınca oynatıcıdaki televizyon simgesiyle (ya da kaynak seçme penceresindeki “Televizyonda aç”la) gönderebilirsin. İki yol var:')}
              </Text>
              <Text>
                <b>{tx('Chromecast / Google TV:')}</b> {tx('hiçbir ayar gerekmez, aynı Wi-Fi\'daysa listede kendiliğinden görünür.')}
              </Text>
              <Text>
                <b>{tx('Diğer akıllı televizyonlar (Samsung, LG…):')}</b> {tx('TV sayfasını aç, adresini televizyonun tarayıcısında bir kez aç ve kaydet. Sayfa açıkken televizyon listede görünür.')}
              </Text>
              <TvPageSetup />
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
