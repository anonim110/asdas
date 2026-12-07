import { Request, Response } from 'express';
import crypto from 'crypto';
import * as authService from '../services/auth.service';
import { env, NATIVE_APP_ORIGINS } from '../config/env';

const REFRESH_COOKIE = 'refreshToken';
const GOOGLE_STATE_COOKIE = 'googleOAuthState';

// On the web the frontend and API live on different sites, so credentialed
// cross-site requests need SameSite=None + Secure. The desktop app serves both
// from the same http://localhost origin, where a Secure cookie would be dropped
// — there we fall back to the plain Lax/insecure cookie used in development.
const crossSiteCookies = env.isProd && !env.isDesktop;

function setRefreshCookie(res: Response, token: string) {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: crossSiteCookies,
    sameSite: crossSiteCookies ? 'none' : 'lax',
    path: '/api/auth',
    maxAge: env.jwt.refreshTtlDays * 24 * 60 * 60 * 1000,
  });
}

// The bundled mobile app (Capacitor origin) gets the refresh token in the JSON
// body and sends it back in the X-Refresh-Token header; browsers keep using the
// httpOnly cookie. The Origin header can't be forged by a web page, so web
// clients never receive the token in readable form.
function isNativeApp(req: Request) {
  const origin = req.headers.origin;
  return typeof origin === 'string' && NATIVE_APP_ORIGINS.includes(origin);
}

function readRefreshToken(req: Request): string | undefined {
  const fromCookie = req.cookies?.[REFRESH_COOKIE];
  if (fromCookie) return fromCookie;
  const header = req.headers['x-refresh-token'];
  if (typeof header === 'string' && header) return header;
  const body = req.body?.refreshToken;
  return typeof body === 'string' && body ? body : undefined;
}

function issueRefresh(req: Request, res: Response, token: string): { refreshToken?: string } {
  setRefreshCookie(res, token);
  return isNativeApp(req) ? { refreshToken: token } : {};
}

function clearRefreshCookie(res: Response) {
  res.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
}

function clientRedirect(path: string) {
  return new URL(path, env.google.clientRedirectBase).toString();
}

function setGoogleStateCookie(res: Response, state: string) {
  res.cookie(GOOGLE_STATE_COOKIE, state, {
    httpOnly: true,
    secure: crossSiteCookies,
    sameSite: 'lax',
    path: '/api/auth/google',
    maxAge: 10 * 60 * 1000,
  });
}

function clearGoogleStateCookie(res: Response) {
  res.clearCookie(GOOGLE_STATE_COOKIE, { path: '/api/auth/google' });
}

// Captures the requesting device's user-agent and IP for session tracking.
function sessionMeta(req: Request) {
  const ua = req.headers['user-agent'];
  return { userAgent: typeof ua === 'string' ? ua : null, ip: req.ip ?? null };
}

export async function register(req: Request, res: Response) {
  const { user, accessToken, refreshToken } = await authService.register(req.body, sessionMeta(req));
  res.status(201).json({ user, accessToken, ...issueRefresh(req, res, refreshToken) });
}

export async function login(req: Request, res: Response) {
  const { identifier, password } = req.body;
  const { user, accessToken, refreshToken } = await authService.login(identifier, password, sessionMeta(req));
  res.json({ user, accessToken, ...issueRefresh(req, res, refreshToken) });
}

// ---- Native app (Android/iOS) Google sign-in ------------------------------
// Google refuses OAuth inside embedded web views, so the app opens this flow in
// the system browser (Custom Tab / SFSafariViewController). The browser's
// cookies are not the app's, so instead of setting the session cookie there we
// hand the app a one-time ticket via the murmurapp:// deep link. The ticket is
// bound (PKCE-style) to a secret verifier that only the app knows, so another
// app registering the same scheme cannot redeem it.
const APP_SCHEME = 'murmurapp://auth';
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;
const TICKET_TTL_MS = 3 * 60 * 1000;
const appTickets = new Map<string, { refreshToken: string; isNew: boolean; challenge: string; expires: number }>();

function sweepTickets() {
  const now = Date.now();
  for (const [k, v] of appTickets) if (v.expires < now) appTickets.delete(k);
}

function appRedirect(params: Record<string, string>) {
  return `${APP_SCHEME}?${new URLSearchParams(params).toString()}`;
}

export async function googleStart(req: Request, res: Response) {
  const challenge = typeof req.query.challenge === 'string' ? req.query.challenge : '';
  const isApp = req.query.app === '1' && CHALLENGE_RE.test(challenge);
  if (req.query.app === '1' && !isApp) {
    res.redirect(appRedirect({ error: 'failed' }));
    return;
  }
  try {
    const state = crypto.randomBytes(24).toString('hex');
    setGoogleStateCookie(res, isApp ? `${state}.${challenge}` : state);
    res.redirect(authService.getGoogleAuthUrl(state));
  } catch {
    res.redirect(isApp ? appRedirect({ error: 'not-configured' }) : clientRedirect('/login?google=not-configured'));
  }
}

export async function googleCallback(req: Request, res: Response) {
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const saved = String(req.cookies?.[GOOGLE_STATE_COOKIE] ?? '');
  const [savedState, challenge] = saved.split('.');
  const isApp = !!challenge && CHALLENGE_RE.test(challenge);
  clearGoogleStateCookie(res);
  const fail = () => res.redirect(isApp ? appRedirect({ error: 'failed' }) : clientRedirect('/login?google=failed'));

  if (!state || !code || !savedState || state !== savedState) {
    fail();
    return;
  }

  try {
    const { refreshToken, isNew } = await authService.loginWithGoogle(code, sessionMeta(req));
    if (isApp) {
      sweepTickets();
      const ticket = crypto.randomBytes(32).toString('base64url');
      appTickets.set(ticket, { refreshToken, isNew, challenge, expires: Date.now() + TICKET_TTL_MS });
      res.redirect(appRedirect({ ticket }));
      return;
    }
    setRefreshCookie(res, refreshToken);
    res.redirect(clientRedirect(isNew ? '/settings?welcome=google' : '/home?google=success'));
  } catch {
    fail();
  }
}

/** Redeems a native-app ticket inside the app's web view and sets its session cookie. */
export async function googleAppExchange(req: Request, res: Response) {
  const ticket = typeof req.body?.ticket === 'string' ? req.body.ticket : '';
  const verifier = typeof req.body?.verifier === 'string' ? req.body.verifier : '';
  sweepTickets();
  const entry = appTickets.get(ticket);
  appTickets.delete(ticket); // single use, even on failure
  if (!entry || verifier.length < 43 || verifier.length > 128) {
    res.status(400).json({ error: 'Invalid or expired sign-in ticket' });
    return;
  }
  const expected = Buffer.from(entry.challenge);
  const actual = Buffer.from(crypto.createHash('sha256').update(verifier).digest('base64url'));
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    res.status(400).json({ error: 'Invalid or expired sign-in ticket' });
    return;
  }
  res.json({ ok: true, isNew: entry.isNew, ...issueRefresh(req, res, entry.refreshToken) });
}

export async function refresh(req: Request, res: Response) {
  const token = readRefreshToken(req);
  const { accessToken, refreshToken } = await authService.rotateRefresh(token ?? '', sessionMeta(req));
  res.json({ accessToken, ...issueRefresh(req, res, refreshToken) });
}

export async function listSessions(req: Request, res: Response) {
  const sessions = await authService.listSessions(req.userId!, readRefreshToken(req));
  res.json({ sessions });
}

export async function revokeSession(req: Request, res: Response) {
  await authService.revokeSession(req.userId!, req.params.id);
  res.status(204).end();
}

export async function revokeOtherSessions(req: Request, res: Response) {
  await authService.revokeOtherSessions(req.userId!, readRefreshToken(req));
  res.status(204).end();
}

export async function logout(req: Request, res: Response) {
  await authService.logout(readRefreshToken(req));
  clearRefreshCookie(res);
  res.status(204).end();
}

export async function me(req: Request, res: Response) {
  const user = await authService.getMe(req.userId!);
  res.json({ user });
}

export async function forgotPassword(req: Request, res: Response) {
  const { code } = await authService.requestPasswordReset(req.body.identifier);
  // `code` is only present outside production so the flow remains testable.
  res.json({ message: 'If that account exists, a code has been sent to its email.', code });
}

export async function resetPassword(req: Request, res: Response) {
  await authService.resetPassword(req.body.identifier, req.body.code, req.body.password);
  res.json({ message: 'Password updated. Please sign in again.' });
}

export async function changePassword(req: Request, res: Response) {
  await authService.changePassword(
    req.userId!,
    req.body.currentPassword,
    req.body.newPassword,
    readRefreshToken(req),
  );
  res.json({ message: 'Password changed.' });
}
