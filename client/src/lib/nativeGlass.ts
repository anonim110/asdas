/**
 * Real iOS Liquid Glass for floating buttons in the iPhone app.
 *
 * Any element with data-glass="<SF Symbol>" (or data-glass="" with a
 * data-glass-title for text pills) gets a native UIGlassEffect control drawn
 * exactly over it by GlassOverlayPlugin (ios-resources/native). The HTML
 * element stays in place, invisible, and keeps handling taps / holds; we only
 * report its position and press state. Elements that are covered (modal,
 * call screen) or off screen are dropped automatically.
 *
 * Optional attributes: data-glass-shape="circle|capsule|rounded",
 * data-glass-tint="clear|brand|danger|accept|toggled|dark",
 * data-glass-title / data-glass-subtitle / data-glass-image, data-glass-size.
 */
import { registerPlugin } from '@capacitor/core';
import { isNativeShell } from './platform';

interface GlassItem {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  symbol?: string;
  symbolSize?: number;
  shape?: string;
  tint?: string;
  title?: string;
  subtitle?: string;
  imageUrl?: string;
}

interface GlassOverlayPlugin {
  sync(options: { items: GlassItem[] }): Promise<void>;
  press(options: { id: string; down: boolean }): Promise<void>;
  info(): Promise<{ liquidGlass: boolean }>;
}

const GlassOverlay = registerPlugin<GlassOverlayPlugin>('GlassOverlay');

export function hasNativeGlass(): boolean {
  if (!isNativeShell()) return false;
  const cap = (window as unknown as { Capacitor?: { getPlatform?: () => string; isPluginAvailable?: (n: string) => boolean } }).Capacitor;
  return cap?.getPlatform?.() === 'ios' && cap?.isPluginAvailable?.('GlassOverlay') !== false;
}

let started = false;
let nextId = 1;
const ids = new WeakMap<Element, string>();
const byId = new Map<string, Element>();
let lastPayload = '';
let scheduled = false;

function idFor(el: Element) {
  let id = ids.get(el);
  if (!id) {
    id = `g${nextId++}`;
    ids.set(el, id);
  }
  byId.set(id, el);
  return id;
}

function isShown(el: HTMLElement, r: DOMRect): boolean {
  if (r.width < 2 || r.height < 2) return false;
  if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return false;
  if (el.closest('[aria-hidden="true"], [inert]')) return false;
  const style = getComputedStyle(el);
  if (style.visibility === 'hidden' || style.display === 'none') return false;
  // Covered by a modal, sheet or the call screen? Probe the centre point.
  const cx = Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width / 2));
  const cy = Math.min(window.innerHeight - 1, Math.max(0, r.top + r.height / 2));
  const top = document.elementFromPoint(cx, cy);
  return !!top && (top === el || el.contains(top));
}

function collect(): GlassItem[] {
  const items: GlassItem[] = [];
  byId.clear();
  document.querySelectorAll<HTMLElement>('[data-glass]').forEach((el) => {
    const r = el.getBoundingClientRect();
    if (!isShown(el, r)) return;
    const d = el.dataset;
    // A hair of space so neighbouring glass buttons don't melt into each other.
    const inset = Math.min(2, r.width / 20);
    items.push({
      id: idFor(el),
      x: Math.round((r.left + inset) * 10) / 10,
      y: Math.round((r.top + inset) * 10) / 10,
      w: Math.round((r.width - inset * 2) * 10) / 10,
      h: Math.round((r.height - inset * 2) * 10) / 10,
      symbol: d.glass || undefined,
      symbolSize: d.glassSize ? Number(d.glassSize) : undefined,
      shape: d.glassShape || (r.width > r.height * 1.3 ? 'capsule' : 'circle'),
      tint: d.glassTint || 'clear',
      title: d.glassTitle || undefined,
      subtitle: d.glassSubtitle || undefined,
      imageUrl: d.glassImage || undefined,
    });
  });
  return items;
}

function flush() {
  scheduled = false;
  const items = collect();
  const payload = JSON.stringify(items);
  if (payload === lastPayload) return;
  lastPayload = payload;
  void GlassOverlay.sync({ items }).catch(() => undefined);
}

export function scheduleGlassSync() {
  if (!started || scheduled) return;
  scheduled = true;
  requestAnimationFrame(flush);
}

export function startNativeGlass() {
  if (started || !hasNativeGlass()) return;
  started = true;
  document.documentElement.classList.add('native-glass');

  const mo = new MutationObserver(scheduleGlassSync);
  mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: false });
  window.addEventListener('scroll', scheduleGlassSync, { passive: true, capture: true });
  window.addEventListener('resize', scheduleGlassSync);
  window.visualViewport?.addEventListener('resize', scheduleGlassSync);
  window.visualViewport?.addEventListener('scroll', scheduleGlassSync);
  // CSS transitions/animations move things without DOM mutations.
  document.addEventListener('transitionend', scheduleGlassSync, true);
  document.addEventListener('animationend', scheduleGlassSync, true);
  setInterval(scheduleGlassSync, 1000);

  // Press feedback: the HTML button gets the touch, the glass reacts.
  let pressed: string | null = null;
  const release = () => {
    if (pressed) void GlassOverlay.press({ id: pressed, down: false }).catch(() => undefined);
    pressed = null;
  };
  document.addEventListener(
    'pointerdown',
    (e) => {
      const el = (e.target as Element | null)?.closest?.('[data-glass]');
      if (!el) return;
      const id = ids.get(el);
      if (!id) return;
      pressed = id;
      void GlassOverlay.press({ id, down: true }).catch(() => undefined);
    },
    true,
  );
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);

  scheduleGlassSync();
}

/** For tests/debugging: what would be sent to the native layer right now. */
export const debugCollectGlass = collect;
