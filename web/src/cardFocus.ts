/**
 * Fareyle ya da dokunarak basılan kartın odağı karta gelsin.
 *
 * `ClickableCard`'ın odaklanabilen düğmesi görünmezdir; karta basınca tarayıcı
 * odağı en yakın odaklanabilir üst öğeye, yani rafın kaydırma alanına verir.
 * Açılan pencere kapanınca odak oraya döner ve çerçeve bütün rafı sarar;
 * klavye ve kumanda da kartın yerine rafın başından sürer.
 */
const CARD = '.astryx-clickable-card';
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex]';

/** Kartın görünmez düğmesine odaklanır; kart kendi düğmesine basıldıysa dokunmaz. */
export function focusCard(target: Element | null): boolean {
  const card = target?.closest<HTMLElement>(CARD);
  if (!card) return false;
  const inner = target!.closest(FOCUSABLE);
  if (inner && inner !== card && card.contains(inner)) return false;
  const button = card.querySelector<HTMLElement>(':scope > button, :scope > a[href]');
  button?.focus({preventScroll: true});
  return Boolean(button);
}

export function installCardFocus() {
  // Yakalama aşaması: pencere açılıp o anki odağı kaydetmeden önce çalışır.
  document.addEventListener('click', event => focusCard(event.target as Element | null), true);
}
