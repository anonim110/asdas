/**
 * Bridge to the real iOS tab bar (UITabBarController, Liquid Glass on iOS 26+)
 * implemented in ios-resources/native/*.swift. Only present in the iOS app.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { isNativeShell } from './platform';

export interface NativeTabItem {
  id: string;
  title: string;
  /** SF Symbol name, e.g. "house" */
  icon: string;
  badge?: number;
  /** Shown as the separate round search button (UISearchTab). */
  search?: boolean;
}

interface NativeTabBarPlugin {
  configure(options: { items: NativeTabItem[]; selected?: string | null }): Promise<{ height: number }>;
  select(options: { id: string | null }): Promise<void>;
  setBadges(options: { badges: Record<string, number> }): Promise<void>;
  setHidden(options: { hidden: boolean }): Promise<{ height: number }>;
  addListener(event: 'select', cb: (e: { id: string; reselect: boolean }) => void): Promise<PluginListenerHandle>;
}

export const NativeTabBar = registerPlugin<NativeTabBarPlugin>('NativeTabBar');

export function hasNativeTabBar(): boolean {
  if (!isNativeShell()) return false;
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string; isPluginAvailable?: (n: string) => boolean } }).Capacitor;
  return cap?.getPlatform?.() === 'ios' && cap?.isPluginAvailable?.('NativeTabBar') !== false;
}

/** Lets the page leave room for the native bar. */
export function setNativeTabBarSpace(height: number) {
  const root = document.documentElement;
  root.classList.add('native-tabbar');
  root.style.setProperty('--native-tabbar-h', `${Math.round(height)}px`);
}
