import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, VStack} from '@astryxdesign/core/Stack';
import {Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {RadioList, RadioListItem} from '@astryxdesign/core/RadioList';

import {QUALITY_OPTIONS, setMaxVideoHeight, useMaxVideoHeight} from './quality';
import {tx} from './tx';

/** Highest video quality the phone/TV player may pick. */
export function QualitySettings({onClose}: {onClose: () => void}) {
  const current = useMaxVideoHeight();
  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={480}>
      <Layout
        header={<DialogHeader title={tx('Video kalitesi')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Text color="secondary">
                {tx('Video takılıyorsa kaliteyi düşür. Yayında seçtiğin kalite yoksa bir alttaki açılır; tek kalitesi olan yayınlar olduğu gibi oynar. Değişiklik bir sonraki açtığın videoda geçerli olur.')}
              </Text>
              <RadioList
                label={tx('En yüksek kalite')}
                isLabelHidden
                value={String(current)}
                onChange={v => setMaxVideoHeight(Number(v))}>
                {QUALITY_OPTIONS.map(o => (
                  <RadioListItem key={o.value} value={String(o.value)} label={o.label} description={o.description} />
                ))}
              </RadioList>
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
