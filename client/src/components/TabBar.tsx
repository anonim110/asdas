import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { haptic } from '../lib/haptics';

export interface TabItem {
  to: string;
  label: string;
  icon: LucideIcon;
  badge?: number;
}

interface Props {
  items: TabItem[];
  /** iPhone: draggable liquid lens. Elsewhere: a plain sliding pill. */
  liquid?: boolean;
  /** Round button on the right (opens the account menu). */
  side: React.ReactNode;
  sideLabel: string;
  onSide: () => void;
  /** Tap on the tab that is already open (scroll to top / refresh). */
  onReselect: (to: string, e: React.MouseEvent) => void;
}

function activeIndexFor(pathname: string, items: TabItem[]) {
  return items.findIndex((i) => pathname === i.to || pathname.startsWith(`${i.to}/`));
}

/**
 * iOS-style floating tab bar: a glass capsule whose selection is a liquid
 * "lens" that glides between tabs. The lens can be dragged with a finger —
 * it swells while held and snaps to the tab under it on release.
 */
export function TabBar({ items, liquid = false, side, sideLabel, onSide, onReselect }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const barRef = useRef<HTMLDivElement>(null);
  const active = activeIndexFor(location.pathname, items);
  const [dragX, setDragX] = useState<number | null>(null); // lens centre while dragging (px)
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const drag = useRef<{ startX: number; moved: boolean; pointerId: number; lastIndex: number } | null>(null);
  const suppressClick = useRef(false);

  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const PAD = 4;
  const cell = width ? (width - PAD * 2) / items.length : 0;
  const indexAt = (x: number) => Math.max(0, Math.min(items.length - 1, Math.floor((x - PAD) / (cell || 1))));

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rect = barRef.current!.getBoundingClientRect();
    drag.current = { startX: e.clientX - rect.left, moved: false, pointerId: e.pointerId, lastIndex: active };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || !barRef.current) return;
    const rect = barRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (!d.moved && Math.abs(x - d.startX) < 8) return;
    if (!d.moved) {
      d.moved = true;
      barRef.current.setPointerCapture(d.pointerId);
    }
    const clamped = Math.max(PAD + cell / 2, Math.min(width - PAD - cell / 2, x));
    setDragX(clamped);
    const idx = indexAt(clamped);
    setHover(idx);
    if (idx !== d.lastIndex) {
      d.lastIndex = idx;
      haptic('light');
    }
  };

  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    // The click some browsers fire right after a drag must not navigate again;
    // others fire none, so the guard expires on its own.
    suppressClick.current = true;
    window.setTimeout(() => (suppressClick.current = false), 350);
    const idx = hover ?? active;
    setDragX(null);
    setHover(null);
    const target = items[idx];
    if (target && idx !== active) navigate(target.to);
  };

  useEffect(() => {
    // A navigation elsewhere ends any half-finished drag.
    setDragX(null);
    setHover(null);
  }, [location.pathname]);

  const lensVisible = active >= 0 || dragX !== null;
  const lensLeft = dragX !== null ? dragX - cell / 2 : PAD + Math.max(active, 0) * cell;
  const highlighted = hover ?? active;

  return (
    <div className="tabbar-wrap">
      <div
        ref={barRef}
        className={`tabbar ${liquid ? 'is-liquid' : ''} ${dragX !== null ? 'is-dragging' : ''}`}
        onPointerDown={liquid ? onPointerDown : undefined}
        onPointerMove={liquid ? onPointerMove : undefined}
        onPointerUp={liquid ? endDrag : undefined}
        onPointerCancel={liquid ? endDrag : undefined}
        role="tablist"
      >
        {lensVisible && cell > 0 && (
          <span
            className="tab-lens"
            aria-hidden="true"
            style={{ width: cell, transform: `translateX(${lensLeft}px)` }}
          >
            <span className="tab-lens-shine" />
          </span>
        )}
        {items.map((item, i) => (
          <NavLink
            key={item.to}
            to={item.to}
            role="tab"
            aria-selected={i === active}
            draggable={false}
            onClick={(e) => {
              if (suppressClick.current) {
                suppressClick.current = false;
                e.preventDefault();
                return;
              }
              onReselect(item.to, e);
            }}
            className={`tabbar-item ${i === highlighted ? 'is-active' : ''}`}
          >
            <span className="tabbar-icon">
              <item.icon size={22} strokeWidth={i === highlighted ? 2.4 : 2} />
              {!!item.badge && item.badge > 0 && <span className="tabbar-badge">{item.badge > 99 ? '99+' : item.badge}</span>}
            </span>
            <span className="tabbar-label">{item.label}</span>
          </NavLink>
        ))}
      </div>

      <button type="button" className="tabbar-side" onClick={onSide} aria-label={sideLabel}>
        {side}
      </button>
    </div>
  );
}
