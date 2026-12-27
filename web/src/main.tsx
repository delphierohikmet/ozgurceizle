import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import './base.css';
import './tv.css';

import {StrictMode, Suspense, lazy, useEffect, useMemo, useState} from 'react';
import type {ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {InternationalizationProvider} from '@astryxdesign/core/i18n';
import trTR from '@astryxdesign/core/locales/tr-TR.generated.js';
import {LayerProvider} from '@astryxdesign/core/Layer';
import {Theme} from '@astryxdesign/core/theme';
import {Center} from '@astryxdesign/core/Center';
import {Spinner} from '@astryxdesign/core/Spinner';
import {CrashBoundary} from './CrashScreen';
import {DEFAULT_THEME, loadLook, loadedLook} from './looks';
import {UpdateNotice} from './UpdateNotice';
import {ProfileGate} from './ProfileGate';
import {installTvNavigation, isTvForced} from './tv';
import {getSettings, useSettings, useThemeMode} from './settings';
import {syncTvZoom} from './tvZoom';
import {installCardFocus} from './cardFocus';
import {installErrorLog} from './errorLog';
import {installPhoneRemoteKeys} from './remoteControl';
import {ASTRYX_TR_EXTRA} from './astryxTexts';
import {tx, uiLocale} from './tx';

installErrorLog();

// Uygulama modülleri (geçmiş, listeler…) yüklenirken localStorage'dan okur.
// Bu yüzden profil seçilmeden içe aktarılmazlar: önce "Kim izliyor?".
const App = lazy(() => import('./App').then(m => ({default: m.App})));
const TvApp = lazy(() => import('./TvApp').then(m => ({default: m.TvApp})));

// Düz tarayıcıda geliştirme (`npm run dev`): sahte arka uç. Sürüm paketine girmez.
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) {
  (await import('./devMock')).installDevMock();
}

installTvNavigation();
installCardFocus();
// Telefon kumandasının yön tuşları, OK ve Geri'si (yerel ağ kumanda sunucusu açıkken).
installPhoneRemoteKeys();

// TVs get the remote-driven layout, phones and desktops the regular one;
// `?tv` previews the TV layout on desktop, and a setting turns it on anywhere.
if (isTvForced || getSettings().tvLayout) document.documentElement.dataset.tv = '';

// Seçili görünüm ilk çizimden önce hazır olsun; yoksa açılışta varsayılan tema bir an görünür.
await loadLook(getSettings().look);

/** Ayarlardaki görünümü ve temayı (açık / koyu / sistem) uygular. */
function TicketSpinner() {
  return <img src={`${import.meta.env.BASE_URL}ticket-loading.svg`} alt="" aria-hidden="true"
    style={{width: '100%', height: '100%', objectFit: 'contain'}} />;
}

/** Bildirimler alt menünün (oynatıcıda denetim çubuğunun) üstünde dursun. */
const DOCK_HEIGHT = 60;

function ThemedRoot({children}: {children: ReactNode}) {
  const mode = useThemeMode();
  const {look, tvLayout} = useSettings();
  const [theme, setTheme] = useState(() => loadedLook(look) ?? DEFAULT_THEME);
  const branded = useMemo(() => ({
    ...theme,
    indicators: {...theme.indicators, spinner: TicketSpinner},
  }), [theme]);
  useEffect(() => {
    let isCurrent = true;
    void loadLook(look).then(next => {
      if (isCurrent) setTheme(next);
    });
    return () => {
      isCurrent = false;
    };
  }, [look]);
  const useTvLayout = isTvForced || tvLayout;
  useEffect(() => {
    if (useTvLayout) document.documentElement.dataset.tv = '';
    else delete document.documentElement.dataset.tv;
    return syncTvZoom(useTvLayout);
  }, [useTvLayout]);
  return (
    <Theme theme={branded} mode={mode}>
      <LayerProvider toast={{inset: {bottom: useTvLayout ? 0 : DOCK_HEIGHT}}}>{children}</LayerProvider>
    </Theme>
  );
}

/** Bileşen kütüphanesinin kendi metinleri (Kapat, Sayfa…) de arayüz dilinde olsun. */
const ASTRYX_LOCALE = uiLocale();
const ASTRYX_MESSAGES = {'tr-TR': {...trTR, ...ASTRYX_TR_EXTRA}};

/** TV düzeni ya da olağan düzen; ayar değişince anında geçer. */
function Screen() {
  const {tvLayout} = useSettings();
  return isTvForced || tvLayout ? <TvApp /> : <App />;
}

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <InternationalizationProvider locale={ASTRYX_LOCALE} messages={ASTRYX_MESSAGES}>
        <ThemedRoot>
          <CrashBoundary>
            <ProfileGate>
              {() => (
                <Suspense
                  fallback={
                    <Center minHeight="100dvh">
                      <Spinner size="xl" label={tx('Açılıyor…')} />
                    </Center>
                  }>
                  <Screen />
                </Suspense>
              )}
            </ProfileGate>
          </CrashBoundary>
          <UpdateNotice />
        </ThemedRoot>
      </InternationalizationProvider>
    </StrictMode>,
  );
}
