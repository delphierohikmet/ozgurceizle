import {beforeEach, describe, expect, it} from 'vitest';

import {initialSubtitle, savedVolume, saveSubtitleChoice, saveVolume} from './playerPrefs';
import {decodeSubtitle} from './playerUtils';

const TR = {file: 'tr.vtt', label: 'Türkçe', language: 'tr', default: true};
const TR_FORCED = {file: 'trf.vtt', label: 'Türkçe [Forced]', language: 'tr'};
const EN = {file: 'en.vtt', label: 'English', language: 'en-US'};

beforeEach(() => window.localStorage.clear());

describe('ses seviyesi', () => {
  it('hatırlanır; sessize almak dönülecek seviyeyi silmez', () => {
    expect(savedVolume()).toEqual({volume: 100, muted: false});
    saveVolume(35, false);
    saveVolume(0, true);
    expect(savedVolume()).toEqual({volume: 35, muted: true});
    saveVolume(35, false);
    expect(savedVolume().muted).toBe(false);
  });

  it('bozuk kayıtta %100', () => {
    window.localStorage.setItem('ozgurceizle.playerVolume.v1', 'yüksek');
    expect(savedVolume().volume).toBe(100);
  });
});

describe('altyazı seçimi', () => {
  it('seçim yoksa yayının varsayılanı', () => {
    expect(initialSubtitle([EN, TR], 'Altyazılı')).toBe(1);
    expect(initialSubtitle([EN], 'Altyazılı')).toBe(-1);
  });

  it('kapatma ve dil, dublaj ile altyazılı kaynak için ayrı hatırlanır', () => {
    saveSubtitleChoice('Türkçe Dublaj', null);
    saveSubtitleChoice('Altyazılı', EN);
    expect(initialSubtitle([TR, EN], 'Türkçe Dublaj')).toBe(-1);
    expect(initialSubtitle([TR, EN], 'Altyazılı')).toBe(1);
  });

  it('zorunlu altyazı yerine tamı; dil yoksa varsayılana döner', () => {
    saveSubtitleChoice(undefined, TR);
    expect(initialSubtitle([TR_FORCED, TR], undefined)).toBe(1);
    expect(initialSubtitle([TR_FORCED], undefined)).toBe(0);
    saveSubtitleChoice(undefined, EN);
    expect(initialSubtitle([TR], undefined)).toBe(0);
  });
});

it('eski Türkçe altyazı dosyasının harfleri bozulmaz', () => {
  // "şğıİ" Windows-1254'te.
  expect(decodeSubtitle(new Uint8Array([0xfe, 0xf0, 0xfd, 0xdd]))).toBe('şğıİ');
  expect(decodeSubtitle(new TextEncoder().encode('şğıİ'))).toBe('şğıİ');
  expect(decodeSubtitle(new Uint8Array([0xff, 0xfe, 0x5f, 0x01]))).toBe('ş');
});
