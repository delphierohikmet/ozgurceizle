/** Oynatıcının yan panellerinde (bölümler, kanallar) klavye: sekmelerde ←/→, satırlarda ↑/↓. */
import type {KeyboardEvent} from 'react';

/** Kapsayıcıdaki düğmelerden odaktakinin `step` ötesindekine geçer; TV gezinmesi oku işlediyse karışmaz. */
function move(event: KeyboardEvent<HTMLElement>, selector: string, step: number): HTMLElement | null {
  if (event.defaultPrevented || step === 0) return null;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const next = items[items.indexOf(document.activeElement as HTMLElement) + step];
  if (!next || !items.includes(document.activeElement as HTMLElement)) return null;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  return next;
}

/** WAI-ARIA sekme düzeni: odak ilerlerken sekme de seçilir. */
export function moveTab(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
  move(event, '[role="tab"]', step)?.click();
}

export function moveRow(event: KeyboardEvent<HTMLElement>) {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  move(event, 'button', step);
}
