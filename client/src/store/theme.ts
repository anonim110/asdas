import { create } from 'zustand';

type Theme = 'light' | 'dark';
export type ThemePref = Theme | 'system';
export type FontScale = 'sm' | 'md' | 'lg';

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

function readPref(): ThemePref {
  try {
    const stored = localStorage.getItem('theme');
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch {
    /* ignore */
  }
  return 'system';
}

function resolve(pref: ThemePref): Theme {
  if (pref === 'system') return media?.matches ? 'dark' : 'light';
  return pref;
}

function applyTheme(theme: Theme) {
  document.documentElement.classList.toggle('dark', theme === 'dark');
  // Tint the browser chrome (iOS Safari toolbar, Android status bar) to match.
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = theme === 'dark' ? '#0d0d0b' : '#eeeae0';
}

const FONT_PX: Record<FontScale, string> = { sm: '15px', md: '16px', lg: '18px' };

function readFont(): FontScale {
  try {
    const v = localStorage.getItem('font-scale');
    if (v === 'sm' || v === 'md' || v === 'lg') return v;
  } catch {
    /* ignore */
  }
  return 'md';
}

function applyFont(scale: FontScale) {
  document.documentElement.style.fontSize = FONT_PX[scale];
}

interface ThemeState {
  /** The theme actually shown. */
  theme: Theme;
  /** What the user picked: light, dark or follow the system. */
  pref: ThemePref;
  font: FontScale;
  toggle: () => void;
  set: (p: ThemePref) => void;
  setFont: (f: FontScale) => void;
}

export const useTheme = create<ThemeState>((set, get) => {
  const pref = readPref();
  const theme = resolve(pref);
  const font = readFont();
  applyTheme(theme);
  applyFont(font);

  // Follow the OS switching between light and dark while "system" is chosen.
  media?.addEventListener?.('change', () => {
    if (get().pref !== 'system') return;
    const next = resolve('system');
    applyTheme(next);
    set({ theme: next });
  });

  const choose = (p: ThemePref) => {
    try {
      localStorage.setItem('theme', p);
    } catch {
      /* ignore */
    }
    const next = resolve(p);
    applyTheme(next);
    set({ pref: p, theme: next });
  };

  return {
    theme,
    pref,
    font,
    toggle: () => choose(get().theme === 'dark' ? 'light' : 'dark'),
    set: choose,
    setFont: (f) => {
      try {
        localStorage.setItem('font-scale', f);
      } catch {
        /* ignore */
      }
      applyFont(f);
      set({ font: f });
    },
  };
});
