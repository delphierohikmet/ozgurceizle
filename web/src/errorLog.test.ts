import {expect, it} from 'vitest';

import {scrub} from './errorLog';

it('günlüğe yol, giriş bilgisi ve klasör adı yazılmaz', () => {
  expect(scrub('istek: https://ali:gizli@tv.example:8080/live/ali/gizli/1.ts bitti')).toBe('istek: http://tv.example:8080/… bitti');
  expect(scrub('https://cdn.example/film?token=abc')).toBe('http://cdn.example/…');
  expect(scrub('http://cdn.example?token=abc')).toBe('http://cdn.example/…');
  expect(scrub('/Users/ayse/Library/x.db açılamadı')).toBe('… açılamadı');
  expect(scrub('C:\\Users\\ayse\\x.db açılamadı')).toBe('… açılamadı');
});
