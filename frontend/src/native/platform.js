export function getPlatform() {
  if (typeof window === 'undefined') return 'web';
  if (window.Capacitor?.isNativePlatform?.() || window.Capacitor) {
    return 'capacitor';
  }
  if (window.__TAURI_INTERNALS__ || window.__TAURI__) {
    return 'tauri';
  }
  return 'web';
}

export function isIOS() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|iPod/i.test(ua) || isIPadOS;
}

export function isAndroid() {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

export function isDesktop() {
  return getPlatform() === 'tauri';
}
