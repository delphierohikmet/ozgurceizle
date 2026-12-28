/**
 * Dokunmatik ekranda karta uzun basınca sağ tık menüsü. Tarayıcıların bir kısmı
 * uzun basışta `contextmenu` olayı üretmez; üretenlerde ikinci menü açılmaz.
 */
const HOLD_MS = 500;
/** Parmak bu kadar kayarsa kaydırma sayılır (px). */
const MAX_MOVE = 10;
const TARGET = '[data-card], [data-card-menu]';

/** Dinleyicileri kurar; dönen işlev kaldırır. */
export function installLongPress(): () => void {
  let timer: number | undefined;
  let start: {x: number; y: number; id: number} | null = null;
  /** Menü bu basışla açıldı: parmak kalkınca gelen tıklama kartı açmasın. */
  let opened = false;

  const cancel = () => {
    window.clearTimeout(timer);
    start = null;
  };
  const onDown = (e: PointerEvent) => {
    cancel();
    opened = false;
    const target = e.target instanceof Element ? e.target : null;
    if (e.pointerType !== 'touch' || !e.isPrimary || !target?.closest(TARGET)) return;
    start = {x: e.clientX, y: e.clientY, id: e.pointerId};
    timer = window.setTimeout(() => {
      start = null;
      if (!target.isConnected) return;
      opened = true;
      target.dispatchEvent(new MouseEvent('contextmenu', {bubbles: true, cancelable: true, clientX: e.clientX, clientY: e.clientY}));
    }, HOLD_MS);
  };
  const onMove = (e: PointerEvent) => {
    if (start?.id === e.pointerId && Math.hypot(e.clientX - start.x, e.clientY - start.y) > MAX_MOVE) cancel();
  };
  const onContext = (e: MouseEvent) => {
    if (!e.isTrusted) return;
    cancel();
    if (opened) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  const onClick = (e: MouseEvent) => {
    // Menünün kendi düğmelerine dokunmak yeni bir basıştır (onDown `opened`ı sıfırlar).
    if (!opened) return;
    opened = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const events = {pointerdown: onDown, pointermove: onMove, pointerup: cancel, pointercancel: cancel, contextmenu: onContext, click: onClick};
  for (const [name, fn] of Object.entries(events)) document.addEventListener(name, fn as EventListener, true);
  document.addEventListener('scroll', cancel, true);
  return () => {
    cancel();
    for (const [name, fn] of Object.entries(events)) document.removeEventListener(name, fn as EventListener, true);
    document.removeEventListener('scroll', cancel, true);
  };
}
