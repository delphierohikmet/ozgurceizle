/** Program hatırlatıcıları: uygulama açıkken programdan 5 dakika önce haber verir (masaüstü ve TV düzeni). */
import {useEffect} from 'react';
import {Button} from '@astryxdesign/core/Button';
import {useToast} from '@astryxdesign/core/Toast';

import type {LiveChannel} from './api';
import {getLiveChannels} from './liveChannels';
import {takeDueReminders} from './liveExtras';
import {notifyNow} from './notify';
import {tx} from './tx';

const CHECK_MS = 30_000;
/** Bildirim programın başlamasına kalan sürede kaçırılmasın diye uzun durur. */
const TOAST_MS = 60_000;

export function useLiveReminders(onOpen: (channel: LiveChannel) => void) {
  const showToast = useToast();
  useEffect(() => {
    const check = () => {
      for (const reminder of takeDueReminders()) {
        const minutes = Math.max(0, Math.round((reminder.start - Date.now() / 1000) / 60));
        const body = `${reminder.channelName}: “${reminder.title}” ${minutes > 0 ? tx('{0} dakika sonra başlıyor', minutes) : tx('başlıyor')}`;
        const uniqueID = `reminder-${reminder.channelId}-${reminder.start}`;
        const channel = getLiveChannels().find(c => c.id === reminder.channelId);
        let dismiss = () => {};
        dismiss = showToast({
          body,
          uniqueID,
          autoHideDuration: TOAST_MS,
          endContent: channel ? (
            <Button
              label={tx('Kanalı aç')}
              size="sm"
              variant="secondary"
              onClick={() => {
                dismiss();
                onOpen(channel);
              }}
            />
          ) : undefined,
        });
        void notifyNow(body);
      }
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    return () => window.clearInterval(timer);
  }, [showToast, onOpen]);
}
