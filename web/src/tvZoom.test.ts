import {expect, it} from 'vitest';

import {tvZoom} from './tvZoom';

it('TV düzeni geniş pencerede büyür, Android TV genişliğinde aynı kalır', () => {
  expect([640, 960, 1100, 1366, 1920, 2560, 3840, 7680].map(tvZoom)).toEqual([1, 1, 1, 1.25, 1.75, 2.25, 3.5, 4]);
});
