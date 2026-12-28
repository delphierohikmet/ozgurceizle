import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {installLongPress} from './longPress';

let remove: () => void;
let card: HTMLButtonElement;
const onMenu = vi.fn();
const onClick = vi.fn();

function touch(type: string, x = 10, y = 10) {
  card.dispatchEvent(Object.assign(new MouseEvent(type, {bubbles: true, clientX: x, clientY: y}), {pointerType: 'touch', isPrimary: true, pointerId: 1}));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  document.body.innerHTML = '<article data-card><button>Film</button></article>';
  card = document.querySelector('button')!;
  card.addEventListener('contextmenu', onMenu);
  card.addEventListener('click', onClick);
  remove = installLongPress();
});
afterEach(() => {
  remove();
  vi.useRealTimers();
});

it('uzun basınca menü açılır, parmak kalkınca kart açılmaz', () => {
  touch('pointerdown', 40, 50);
  vi.advanceTimersByTime(600);
  expect(onMenu).toHaveBeenCalledOnce();
  expect(onMenu.mock.calls[0]![0]).toMatchObject({clientX: 40, clientY: 50});
  touch('pointerup');
  card.click();
  expect(onClick).not.toHaveBeenCalled();
  touch('pointerdown');
  touch('pointerup');
  card.click();
  expect(onClick).toHaveBeenCalledOnce();
});

it('kısa dokunuş ve kaydırma menü açmaz', () => {
  touch('pointerdown');
  vi.advanceTimersByTime(200);
  touch('pointerup');
  touch('pointerdown');
  touch('pointermove', 10, 40);
  vi.advanceTimersByTime(1000);
  expect(onMenu).not.toHaveBeenCalled();
});
