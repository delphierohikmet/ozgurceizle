import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {DISPOSABLE_KEYS, saveLocal} from './storage';

/** Toplam `limit` karakterden fazlasını almayan depo. */
function limitStorage(limit: number) {
  const original = window.localStorage.setItem.bind(window.localStorage);
  vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
    let used = value.length;
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const other = window.localStorage.key(i)!;
      if (other !== key) used += window.localStorage.getItem(other)!.length;
    }
    if (used > limit) throw new DOMException('dolu', 'QuotaExceededError');
    original(key, value);
  });
}

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('saveLocal', () => {
  it('yer kalmayınca yalnız gereken önbellekleri siler', () => {
    limitStorage(100);
    saveLocal(DISPOSABLE_KEYS[0]!, 'x'.repeat(60));
    saveLocal(DISPOSABLE_KEYS[4]!, 'y'.repeat(30));
    expect(saveLocal('ozgurceizle.history.v1', 'h'.repeat(50))).toBe(true);
    expect(window.localStorage.getItem(DISPOSABLE_KEYS[0]!)).toBeNull();
    expect(window.localStorage.getItem(DISPOSABLE_KEYS[4]!)).toHaveLength(30);
  });

  it('önbellek kendisi için başkasını silmez; sığmayan kişisel veri eskisini bozmaz', () => {
    limitStorage(100);
    saveLocal('ozgurceizle.lists.v1', 'l'.repeat(70));
    expect(saveLocal(DISPOSABLE_KEYS[0]!, 'x'.repeat(60))).toBe(false);
    expect(saveLocal('ozgurceizle.lists.v1', 'l'.repeat(200))).toBe(false);
    expect(window.localStorage.getItem('ozgurceizle.lists.v1')).toHaveLength(70);
  });
});
