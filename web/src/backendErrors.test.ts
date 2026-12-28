import {afterEach, expect, it} from 'vitest';

import {BACKEND_EN} from './backendErrors.en';
import {EN} from './i18n.en';
import {backendText, setDictionary} from './tx';

afterEach(() => setDictionary(null));

const sources = import.meta.glob<string>('../../src-tauri/src/*.rs', {query: '?raw', import: 'default', eager: true});

/** Rust'ta kullanıcıya dönen Türkçe hata metinleri; değer yerleri `{0}`, `{1}`… olarak. */
function rustErrors(): Map<string, string> {
  const found = new Map<string, string>();
  const literal = /(?:\bErr|ok_or|ok_or_else|map_err|Some|then)\(\s*(?:\|[^|]*\|\s*)?(?:Some\()?(?:format!\(\s*)?"((?:[^"\\]|\\.)*)"/g;
  for (const [file, source] of Object.entries(sources)) {
    const code = source.split('#[cfg(test)]')[0] ?? '';
    for (const [, raw = ''] of code.matchAll(literal)) {
      // `Some("…")` ile verilen eylem açıklaması, hata değil.
      if (!/[çğıöşüÇĞİÖŞÜ]/.test(raw) || raw.startsWith('android:')) continue;
      let slot = 0;
      found.set(raw.replace(/\{[^}]*\}/g, () => `{${slot++}}`), file);
    }
  }
  return found;
}

it('Rust kaynağındaki her hata metninin İngilizcesi var', () => {
  const errors = rustErrors();
  expect(errors.size).toBeGreaterThan(60);
  setDictionary(EN, BACKEND_EN);
  const missing = [...errors].filter(([text]) => backendText(text) === text).map(([text, file]) => `${file}: ${text}`);
  expect(missing).toEqual([]);
});

it('değerleri korur, iç içe metni de çevirir; bilinmeyeni bozmaz', () => {
  expect(backendText('Kod yanlış')).toBe('Kod yanlış');
  setDictionary(EN, BACKEND_EN);
  expect(backendText('indirilemedi: HTTP 404 Not Found')).toBe('could not download: HTTP 404 Not Found');
  expect(backendText('indirilemedi: sunucuya bağlanılamadı')).toBe('could not download: could not connect to the server');
  expect(backendText('“Ctrl+X” geçerli bir kısayol değil: $& {0}')).toBe('“Ctrl+X” is not a valid shortcut: $& {0}');
  expect(backendText('unknown failure')).toBe('unknown failure');
});
