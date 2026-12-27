import {useCallback, useLayoutEffect, useRef} from 'react';

/**
 * Kimliği hiç değişmeyen, çağrılınca son çizimdeki işlevi çalıştıran geri çağrı.
 * `memo` ile sarılı büyük bileşenlere verilir: üst bileşen başka bir nedenle
 * yeniden çizilince (pencere açma, arama kutusuna yazma) onlar çizilmez.
 */
export function useStableCallback<Args extends unknown[], Result>(fn: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}
