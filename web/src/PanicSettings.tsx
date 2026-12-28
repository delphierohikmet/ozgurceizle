import {useEffect, useState} from 'react';
import {Dialog, DialogHeader} from '@astryxdesign/core/Dialog';
import {Layout, LayoutContent, LayoutFooter} from '@astryxdesign/core/Layout';
import {HStack, StackItem, VStack} from '@astryxdesign/core/Stack';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Button} from '@astryxdesign/core/Button';
import {Switch} from '@astryxdesign/core/Switch';
import {Kbd} from '@astryxdesign/core/Kbd';
import {Banner} from '@astryxdesign/core/Banner';
import {Card} from '@astryxdesign/core/Card';
import {useToast} from '@astryxdesign/core/Toast';

import {errorText} from './api';
import {DEFAULT_PANIC_SHORTCUT, changePanicShortcut, shortcutFromEvent, usePanicShortcut} from './panic';
import {tx} from './tx';

/**
 * "Panik tuşu" settings: what it does, the current shortcut, turning it off
 * and recording a new one by simply pressing it.
 */
export function PanicSettings({onClose}: {onClose: () => void}) {
  const showToast = useToast();
  const {shortcut, isAvailable} = usePanicShortcut();
  const [isRecording, setIsRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // Remembered so turning it back on restores the user's own shortcut.
  const [lastShortcut, setLastShortcut] = useState(shortcut ?? DEFAULT_PANIC_SHORTCUT);
  useEffect(() => {
    if (shortcut) setLastShortcut(shortcut);
  }, [shortcut]);

  const apply = async (next: string, message: string) => {
    setIsSaving(true);
    setError(null);
    try {
      await changePanicShortcut(next);
      showToast({body: message, uniqueID: 'panic-settings'});
    } catch (err) {
      setError(errorText(err));
    } finally {
      setIsSaving(false);
    }
  };

  // Recording: the next real key press (with its modifiers) becomes the shortcut.
  useEffect(() => {
    if (!isRecording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setIsRecording(false);
        setHint(null);
        return;
      }
      const {shortcut: next, hint: why} = shortcutFromEvent(e);
      if (!next) {
        if (why) setHint(why);
        return;
      }
      setIsRecording(false);
      setHint(null);
      void apply(next, tx('Panik tuşu artık {0}', next));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRecording]);

  return (
    <Dialog isOpen onOpenChange={open => !open && onClose()} width={520}>
      <Layout
        header={<DialogHeader title={tx('Panik tuşu')} onOpenChange={open => !open && onClose()} />}
        content={
          <LayoutContent padding={4}>
            <VStack gap={5}>
              <Text color="secondary">
                {tx('Biri odaya girdiğinde tek tuşla bütün programı gizler: video durur, pencere ekrandan ve görev çubuğundan kaybolur. Aynı tuşa tekrar bastığında pencere geri gelir ve video kaldığı yerden sürer. Program arka plandayken, başka bir pencere öndeyken de çalışır.')}
              </Text>

              {!isAvailable ? (
                <Banner
                  status="info"
                  title={tx('Bu cihazda yok')}
                  description={tx('Panik tuşu yalnızca Windows, macOS ve Linux sürümünde çalışır.')}
                  collapsible={false}
                />
              ) : (
                <>
                  <Switch
                    label={tx('Panik tuşu açık')}
                    description={shortcut ? undefined : tx('Kapalıyken hiçbir tuş programı gizlemez.')}
                    value={shortcut !== null}
                    isLoading={isSaving}
                    onChange={on =>
                      void (on
                        ? apply(lastShortcut, tx('Panik tuşu açıldı: {0}', lastShortcut))
                        : apply('', tx('Panik tuşu kapatıldı')))
                    }
                  />

                  {shortcut !== null && (
                    <Card padding={4}>
                      <HStack gap={4} vAlign="center">
                        <StackItem size="fill">
                          <VStack gap={1}>
                            <Text type="supporting" color="secondary">
                              {isRecording ? tx('Yeni kısayola bas… (vazgeçmek için Esc)') : tx('Şu anki kısayol')}
                            </Text>
                            {isRecording ? (
                              <Heading level={3}>…</Heading>
                            ) : (
                              <Kbd keys={shortcut} />
                            )}
                          </VStack>
                        </StackItem>
                        <Button
                          label={isRecording ? tx('Vazgeç') : tx('Değiştir')}
                          variant="secondary"
                          isDisabled={isSaving}
                          onClick={() => {
                            setError(null);
                            setHint(null);
                            setIsRecording(r => !r);
                          }}
                        />
                      </HStack>
                    </Card>
                  )}

                  {hint && (
                    <Text type="supporting" color="secondary">
                      {hint}
                    </Text>
                  )}
                  {error && <Banner status="error" title={tx('Kısayol ayarlanamadı')} description={error} collapsible={false} />}

                  <Text type="supporting" color="secondary">
                    {tx('İpucu: tek elle hızlıca basabileceğin, başka programların kullanmadığı bir tuş seç. F1–F12 tek başına olabilir; harf ve rakamlar Ctrl ya da Alt ile birlikte olmalı.')}
                  </Text>
                </>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter>
            <HStack gap={2} hAlign="end">
              {isAvailable && shortcut !== DEFAULT_PANIC_SHORTCUT && (
                <Button
                  label={tx('Varsayılana dön ({0})', DEFAULT_PANIC_SHORTCUT)}
                  variant="ghost"
                  isDisabled={isSaving}
                  onClick={() => void apply(DEFAULT_PANIC_SHORTCUT, tx('Panik tuşu artık {0}', DEFAULT_PANIC_SHORTCUT))}
                />
              )}
              <Button label={tx('Tamam')} variant="primary" onClick={onClose} />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
