import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { haptic } from '../lib/haptics';
import { isNativeShell } from '../lib/platform';
import { useTheme } from '../store/theme';

const PULL_TRIGGER = 72;
const PULL_MAX = 110;

function modalOpen() {
  return !!document.querySelector('[role="dialog"], .modal-backdrop');
}

/**
 * Phone niceties, mounted once in Layout:
 *  - pull-to-refresh (refetches every visible query)
 *  - bottom bar / compose button hide while scrolling down, return on scroll up
 *  - left-edge swipe = back (native app only; Safari has its own)
 *  - native status bar follows the app theme
 */
export function MobileEnhancements({ disabled }: { disabled?: boolean }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const theme = useTheme((s) => s.theme);
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const pullRef = useRef(0);

  // --- pull to refresh ------------------------------------------------------
  useEffect(() => {
    if (disabled) return;
    let startY = 0;
    let startX = 0;
    let tracking = false;
    let armed = false;

    const onStart = (e: TouchEvent) => {
      if (refreshing || window.scrollY > 0 || e.touches.length !== 1 || modalOpen()) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      tracking = true;
      armed = false;
    };
    const onMove = (e: TouchEvent) => {
      if (!tracking) return;
      const dy = e.touches[0].clientY - startY;
      const dx = Math.abs(e.touches[0].clientX - startX);
      if (dy <= 0 || window.scrollY > 0 || dx > dy) {
        if (pullRef.current) setPull((pullRef.current = 0));
        if (dx > dy) tracking = false;
        return;
      }
      const dist = Math.min(PULL_MAX, dy * 0.5);
      if (dist >= PULL_TRIGGER && !armed) {
        armed = true;
        haptic('light');
      } else if (dist < PULL_TRIGGER) armed = false;
      pullRef.current = dist;
      setPull(dist);
    };
    const onEnd = async () => {
      if (!tracking) return;
      tracking = false;
      const dist = pullRef.current;
      if (dist >= PULL_TRIGGER) {
        setRefreshing(true);
        setPull((pullRef.current = PULL_TRIGGER * 0.75));
        try {
          await Promise.all([queryClient.refetchQueries({ type: 'active' }), new Promise((r) => setTimeout(r, 450))]);
          haptic('success');
        } finally {
          setRefreshing(false);
          setPull((pullRef.current = 0));
        }
      } else {
        setPull((pullRef.current = 0));
      }
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchmove', onMove, { passive: true });
    window.addEventListener('touchend', onEnd);
    window.addEventListener('touchcancel', onEnd);
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('touchend', onEnd);
      window.removeEventListener('touchcancel', onEnd);
    };
  }, [disabled, refreshing, queryClient]);

  // --- hide bottom bar on scroll down -------------------------------------
  useEffect(() => {
    const root = document.documentElement;
    let last = window.scrollY;
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY;
        const delta = y - last;
        if (y < 80 || delta < -6) root.classList.remove('nav-hidden');
        else if (delta > 8) root.classList.add('nav-hidden');
        if (Math.abs(delta) > 6) last = y;
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      root.classList.remove('nav-hidden');
    };
  }, []);

  // Show the bar again on every navigation.
  useEffect(() => {
    document.documentElement.classList.remove('nav-hidden');
  }, [location.pathname]);

  // --- edge swipe back (native shell) -------------------------------------
  useEffect(() => {
    if (!isNativeShell()) return;
    let sx = 0;
    let sy = 0;
    let edge = false;
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0];
      edge = t.clientX < 24 && e.touches.length === 1;
      sx = t.clientX;
      sy = t.clientY;
    };
    const onEnd = (e: TouchEvent) => {
      if (!edge) return;
      edge = false;
      const t = e.changedTouches[0];
      if (t.clientX - sx > 90 && Math.abs(t.clientY - sy) < 60 && window.history.length > 1) {
        haptic('light');
        navigate(-1);
      }
    };
    window.addEventListener('touchstart', onStart, { passive: true });
    window.addEventListener('touchend', onEnd);
    return () => {
      window.removeEventListener('touchstart', onStart);
      window.removeEventListener('touchend', onEnd);
    };
  }, [navigate]);

  // --- native status bar --------------------------------------------------
  useEffect(() => {
    if (!isNativeShell()) return;
    import('@capacitor/status-bar')
      .then(async ({ StatusBar, Style }) => {
        await StatusBar.setStyle({ style: theme === 'dark' ? Style.Dark : Style.Light });
        await StatusBar.setOverlaysWebView({ overlay: true }).catch(() => undefined);
      })
      .catch(() => undefined);
  }, [theme]);

  if (disabled || (pull === 0 && !refreshing)) return null;
  const progress = Math.min(1, pull / PULL_TRIGGER);
  return (
    <div
      className="ptr-indicator pointer-events-none fixed inset-x-0 z-[60] flex justify-center lg:hidden"
      style={{ top: `calc(env(safe-area-inset-top) + ${pull - 44}px)`, opacity: Math.max(0.2, progress) }}
      aria-hidden="true"
    >
      <span className="ptr-bubble flex h-10 w-10 items-center justify-center rounded-full">
        <RefreshCw
          size={18}
          className={refreshing ? 'animate-spin text-brand' : progress >= 1 ? 'text-brand' : ''}
          style={refreshing ? undefined : { transform: `rotate(${progress * 270}deg)` }}
        />
      </span>
    </div>
  );
}
