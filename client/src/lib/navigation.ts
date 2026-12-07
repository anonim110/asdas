/** Lets non-React code (push taps, deep links) navigate inside the SPA. */
type Navigate = (to: string) => void;
let navigateFn: Navigate | null = null;
let pending: string | null = null;

export function setNavigator(fn: Navigate | null) {
  navigateFn = fn;
  if (fn && pending) {
    const to = pending;
    pending = null;
    fn(to);
  }
}

export function navigateTo(to: string) {
  if (!to.startsWith('/')) return;
  if (navigateFn) navigateFn(to);
  else pending = to; // app still starting: go there once the router is ready
}
