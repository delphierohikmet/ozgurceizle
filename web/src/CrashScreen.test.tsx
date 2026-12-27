import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach, expect, it, vi} from 'vitest';

import {CrashBoundary} from './CrashScreen';
import {errorLogCount} from './errorLog';

afterEach(() => vi.restoreAllMocks());

function Broken(): never {
  throw new Error('çizilemedi');
}

it('çöken ekranın yerine yeniden yükleme gösterir ve hatayı günlüğe yazar', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const box = document.createElement('main');
  const root = createRoot(box);
  act(() => root.render(<CrashBoundary><Broken /></CrashBoundary>));
  expect(box.textContent).toContain('Beklenmedik bir hata oldu');
  expect(box.textContent).toContain('Yeniden yükle');
  expect(errorLogCount()).toBe(1);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
