import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

const ROOT_ROUTES = new Set(['/', '/welcome', '/login']);

export function isNativePlatform() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/**
 * Wire Android hardware back button handling for React Router.
 * Navigates back within the app history stack when possible, and exits cleanly
 * when pressed from a top-level root screen.
 */
export function initAndroidBackButton(router) {
  if (!isNativePlatform() || !router) return () => {};

  let handle = null;
  let disposed = false;

  Promise.resolve(
    App.addListener('backButton', ({ canGoBack }) => {
      const path = router.state?.location?.pathname || '/';
      // An open sheet, photo or menu closes first, as Escape does; only then does Back leave the page.
      if (typeof document !== 'undefined' && document.querySelector('[aria-modal="true"], .action-menu-pop')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        return;
      }
      const historyIdx = typeof window !== 'undefined' ? (window.history.state?.idx ?? 0) : 0;

      if (!ROOT_ROUTES.has(path) && (historyIdx > 0 || canGoBack)) {
        router.navigate(-1);
        return;
      }
      if (!ROOT_ROUTES.has(path)) {
        router.navigate('/', { replace: true });
        return;
      }
      App.exitApp();
    }),
  )
    .then((listener) => {
      if (disposed) listener.remove();
      else handle = listener;
    })
    .catch(() => {
      /* plugin unavailable */
    });

  return () => {
    disposed = true;
    if (handle) handle.remove();
  };
}
