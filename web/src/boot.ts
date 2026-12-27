/**
 * Giriş noktası. İngilizce seçiliyse sözlük, uygulama modülleri içe
 * aktarılmadan önce yüklenir: modül düzeyindeki metinler de çevrilir.
 * Burada `settings` içe aktarılmaz, dil doğrudan kayıttan okunur.
 */
import {setDictionary} from './tx';

function savedLanguage(): 'tr' | 'en' {
  try {
    const saved = JSON.parse(window.localStorage.getItem('ozgurceizle.settings.v1') ?? '{}') as {language?: unknown} | null;
    return saved?.language === 'en' ? 'en' : 'tr';
  } catch {
    return 'tr';
  }
}

if (savedLanguage() === 'en') {
  try {
    const [{EN}, {BACKEND_EN}] = await Promise.all([import('./i18n.en'), import('./backendErrors.en')]);
    setDictionary(EN, BACKEND_EN);
    document.documentElement.lang = 'en';
  } catch (err) {
    console.error('İngilizce sözlük yüklenemedi', err);
  }
}

await import('./main');
