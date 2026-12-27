import {beforeEach, expect, it} from 'vitest';

import {focusCard} from './cardFocus';

beforeEach(() => {
  document.body.innerHTML = `
    <div id="raf" tabindex="0">
      <div class="astryx-clickable-card"><button id="kart"></button><img id="afis"><span><button id="sil"></button></span></div>
    </div><p id="disari"></p>`;
});

const at = (id: string) => document.getElementById(id)!;

it('afişe basınca odak rafa değil kartın düğmesine gelir', () => {
  at('raf').focus();
  expect(focusCard(at('afis'))).toBe(true);
  expect(document.activeElement).toBe(at('kart'));
});

it('kartın içindeki başka düğmeye ve kart dışına karışmaz', () => {
  at('sil').focus();
  expect(focusCard(at('sil'))).toBe(false);
  expect(document.activeElement).toBe(at('sil'));
  expect(focusCard(at('disari'))).toBe(false);
  expect(focusCard(null)).toBe(false);
});
