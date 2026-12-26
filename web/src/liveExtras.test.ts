import {expect, it} from 'vitest';

import {resolveDiscordImage} from './discordPresence';
import {takeDueReminders, toggleReminder} from './liveExtras';

it('hatırlatıcı sınırı dolunca en yakın program korunur', () => {
  for (let i = 1; i <= 50; i += 1) toggleReminder({channelId: 'k', channelName: 'K', title: `P${i}`, start: i * 10_000});
  expect(toggleReminder({channelId: 'k', channelName: 'K', title: 'İlk', start: 5_000})).toBe(true);
  expect(takeDueReminders(4_900).map(r => r.title)).toEqual(['İlk']);
});

it('Discord görseli vekil adresinden asıl adrese çevrilir', () => {
  const poster = 'https://ornek.test/afis.jpg';
  expect(resolveDiscordImage(`http://127.0.0.1:5000/img?k=ab12&u=${encodeURIComponent(poster)}`)).toBe(poster);
  expect(resolveDiscordImage('http://127.0.0.1:5000/img?k=ab12&u=http%3A%2F%2Fyerel')).toContain('icons/128x128.png');
});
