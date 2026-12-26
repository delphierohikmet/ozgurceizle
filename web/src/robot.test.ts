import {expect, it} from 'vitest';

import {fold} from './robot';

it('fold bütün aksanları atar', () => {
  expect(fold('IĞDIR Şöförü Çığ İzmir')).toBe('igdir soforu cig izmir');
  expect(fold('Amélie Señor')).toBe('amelie senor');
});
