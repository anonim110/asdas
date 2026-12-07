/**
 * Platform detection + the "liquid glass" theme switch.
 * `glass` on <html> turns the theme on (default everywhere; user can turn it off
 * in Settings → Appearance, stored as localStorage.glass = '0' | '1').
 * `ios` / `native` are added for iPhone-specific tweaks.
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

export function glassPreference(): boolean {
  try {
    return localStorage.getItem('glass') !== '0';
  } catch {
    return true;
  }
}

export function setGlassClass(on: boolean) {
  document.documentElement.classList.toggle('liquid', on);
}

export function applyPlatformClasses() {
  const root = document.documentElement;
  setGlassClass(glassPreference());
  if (isIOS()) root.classList.add('ios');
  if (isNativeShell()) root.classList.add('native');
}
