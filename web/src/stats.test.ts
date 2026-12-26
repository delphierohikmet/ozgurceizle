import {expect, it} from 'vitest';

import {summarize} from './stats';

it('istatistikte son 14 gün takvim günüdür', () => {
  const {recent} = summarize({days: {}, titles: {}}, new Date(2026, 2, 30, 0, 30));
  expect(new Set(recent.map(r => r.day)).size).toBe(14);
  expect(recent[13].day).toBe('2026-03-30');
  expect(recent[0].day).toBe('2026-03-17');
});
