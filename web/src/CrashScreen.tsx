/** Beklenmedik bir çizim hatasında boş ekran yerine: ne olduğu, yeniden yükleme ve hata günlüğü. */
import {Component, useEffect, useRef, useState} from 'react';
import type {ErrorInfo, ReactNode} from 'react';

import {Button} from '@astryxdesign/core/Button';
import {Center} from '@astryxdesign/core/Center';
import {EmptyState} from '@astryxdesign/core/EmptyState';
import {HStack} from '@astryxdesign/core/HStack';
import {Icon} from '@astryxdesign/core/Icon';
import {Text} from '@astryxdesign/core/Text';
import {VStack} from '@astryxdesign/core/VStack';
import {ArrowClockwise, WarningCircle} from '@phosphor-icons/react';

import {logError, saveErrorLog} from './errorLog';
import {tx} from './tx';

function CrashScreen() {
  const [note, setNote] = useState('');
  // Kumandada ve klavyede tek tuşla yeniden yüklensin.
  const reload = useRef<HTMLButtonElement>(null);
  useEffect(() => reload.current?.focus(), []);
  const save = () =>
    void saveErrorLog().then(
      ({path}) => setNote(path ? tx('Hata günlüğü kaydedildi: {0}', path) : tx('Hata günlüğü panoya kopyalandı')),
      () => setNote(tx('Hata günlüğü kaydedilemedi')),
    );
  return (
    <Center minHeight="100dvh" role="main" style={{background: 'var(--color-background-body)'}}>
      <VStack gap={3} hAlign="center" padding={4}>
        <EmptyState
          headingLevel={1}
          icon={<Icon icon={WarningCircle} size="lg" />}
          title={tx('Beklenmedik bir hata oldu')}
          description={tx('Listelerin ve izleme geçmişin duruyor. Yeniden yüklemek çoğu zaman yeter.')}
          actions={
            <HStack gap={2} wrap="wrap" justify="center">
              <Button ref={reload} label={tx('Yeniden yükle')} variant="primary" icon={<Icon icon={ArrowClockwise} />} onClick={() => window.location.reload()} />
              <Button label={tx('Hata günlüğünü kaydet')} variant="secondary" onClick={save} />
            </HStack>
          }
        />
        <Text type="supporting" color="secondary" role="status">
          {note}
        </Text>
      </VStack>
    </Center>
  );
}

export class CrashBoundary extends Component<{children: ReactNode}, {hasCrashed: boolean}> {
  state = {hasCrashed: false};

  static getDerivedStateFromError() {
    return {hasCrashed: true};
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Bileşen adları yeter; yığının tamamı günlüğü doldurur.
    const where = [...(info.componentStack ?? '').matchAll(/at (\w+)/g)].slice(0, 4).map(m => m[1]).join(' < ');
    logError('error', error.message, where);
  }

  render() {
    return this.state.hasCrashed ? <CrashScreen /> : this.props.children;
  }
}
