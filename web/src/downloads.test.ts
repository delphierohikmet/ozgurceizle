import {describe, expect, it} from 'vitest';

import {formatEta} from './downloads';

describe('formatEta', () => {
  it('birim sınırlarında bir üst birime geçer', () => {
    expect(formatEta(59.2)).toBe('~1 dk kaldı');
    expect(formatEta(42)).toBe('42 sn kaldı');
    expect(formatEta(3599)).toBe('~1 sa 0 dk kaldı');
  });
  it('bilinmeyen süreyi boş bırakır', () => {
    expect(formatEta(Infinity)).toBe('');
    expect(formatEta(0)).toBe('');
  });
});
