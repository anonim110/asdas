/**
 * Platform detection. Adds `ios` to <html> on iPhone/iPad/iPod (and inside the
 * Capacitor iOS shell) which switches on the "liquid glass" theme in index.css.
 *
 * Override for testing / preference: localStorage.glass = '1' (force on) or '0' (force off).
 */
export function isIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // iPadOS 13+ reports itself as a Mac but has a touch screen.
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1;
}

export function isNativeShell(): boolean {
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  try {
    return !!cap?.isNativePlatform?.();
  } catch {
    return false;
  }
}

export function glassEnabled(): boolean {
  try {
    const forced = localStorage.getItem('glass');
    if (forced === '1') return true;
    if (forced === '0') return false;
  } catch {
    /* storage blocked */
  }
  return isIOS() || isNativeShell();
}

export function applyPlatformClasses() {
  const root = document.documentElement;
  if (glassEnabled()) root.classList.add('ios');
  if (isNativeShell()) root.classList.add('native');
}
