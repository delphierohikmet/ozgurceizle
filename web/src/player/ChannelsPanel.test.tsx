// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import type {Root} from 'react-dom/client';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import type {LiveChannel} from '../api';
import {ChannelsPanel} from './ChannelsPanel';

const channel = (n: number, name = `Kanal ${n}`): LiveChannel => ({
  id: `k${n}`, name, logo: '', group: n % 2 ? 'Haber' : 'Spor', quality: '', url: `https://ornek.test/${n}`, isPartTime: false,
  isGeoBlocked: false, tvgId: '', tvgName: '', chno: null, hasCatchup: false,
}) as LiveChannel;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  window.localStorage.clear();
  Element.prototype.scrollIntoView = () => {};
  host = document.body.appendChild(document.createElement('main'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const rows = () => [...host.querySelectorAll<HTMLButtonElement>('button[title]')];
const press = (target: Element, key: string) =>
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})); });
const type = (text: string) =>
  act(() => {
    const input = host.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', {bubbles: true}));
  });

it('çok uzun listede açık kanalı gösterir ve odağı ona koyar', () => {
  const list = Array.from({length: 1500}, (_, i) => channel(i + 1));
  act(() => root.render(<ChannelsPanel channels={list} current={list[1399]} onSelect={() => {}} onClose={() => {}} />));
  expect(rows()).toHaveLength(400);
  expect(document.activeElement).toBe(host.querySelector('[aria-current]'));
  expect(document.activeElement?.getAttribute('title')).toBe('Kanal 1400');
  press(document.activeElement!, 'ArrowDown');
  expect(document.activeElement?.getAttribute('title')).toBe('Kanal 1401');
});

it('bütün gruplarda arar; Esc önce aramayı temizler, sonra kapatır', () => {
  const onClose = vi.fn();
  const list = [...Array.from({length: 20}, (_, i) => channel(i + 1)), channel(99, 'Çiçek TV')];
  act(() => root.render(<ChannelsPanel channels={list} current={list[0]} onSelect={() => {}} onClose={onClose} />));
  type('cicek');
  expect(rows().map(r => r.title)).toEqual(['Çiçek TV']);
  press(host.querySelector('input')!, 'Escape');
  expect(rows()).toHaveLength(21);
  expect(onClose).not.toHaveBeenCalled();
  press(host.querySelector('input')!, 'Escape');
  expect(onClose).toHaveBeenCalledOnce();
});
