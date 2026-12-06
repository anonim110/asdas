import { create } from 'zustand';
import { glassPreference, setGlassClass } from '../lib/platform';

interface GlassState {
  enabled: boolean;
  set: (on: boolean) => void;
}

export const useGlass = create<GlassState>((set) => ({
  enabled: glassPreference(),
  set: (on) => {
    try {
      localStorage.setItem('glass', on ? '1' : '0');
    } catch {
      /* storage blocked */
    }
    setGlassClass(on);
    set({ enabled: on });
  },
}));
