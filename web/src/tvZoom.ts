/**
 * TV düzeni 960 piksel genişliğe göre çizilir: Android TV, 1080p ekranda bu
 * genişliği bildirir ve yazılar iri görünür. Bilgisayarda TV görünümü açılınca
 * pencere 1920 ya da 3840 piksel olur; yazılar uzaktan okunmayacak kadar
 * küçülür. Bu yüzden pencere genişledikçe web görünümü yakınlaştırılır.
 */
import {isTv} from './tv';
import {isTauriRuntime} from './webApi';

/** Yakınlaştırmasız kullanılan en geniş düzen (px). */
const BASE_WIDTH = 1100;

/** Yakınlaştırmasız pencere genişliğine göre kat; çeyrek adımlarla. */
export function tvZoom(width: number): number {
  return Math.min(4, Math.max(1, Math.round((width / BASE_WIDTH) * 4) / 4));
}

let current = 1;

async function apply(zoom: number) {
  if (zoom === current) return;
  const previous = current;
  current = zoom;
  try {
    const {getCurrentWebview} = await import('@tauri-apps/api/webview');
    await getCurrentWebview().setZoom(zoom);
  } catch {
    current = previous; // bu platformda yakınlaştırma yok
  }
}

/** TV düzeni açıkken yakınlaştırmayı pencereyle eşler; dönen işlev izlemeyi bırakır. */
export function syncTvZoom(isTvLayout: boolean): () => void {
  if (!isTauriRuntime() || isTv) return () => {};
  if (!isTvLayout) {
    void apply(1);
    return () => {};
  }
  let timer: number | undefined;
  // `innerWidth` yakınlaştırılmış pikseldir; çarpınca asıl genişlik çıkar.
  const update = () => void apply(tvZoom(window.innerWidth * current));
  const onResize = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(update, 200);
  };
  update();
  window.addEventListener('resize', onResize);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('resize', onResize);
  };
}
