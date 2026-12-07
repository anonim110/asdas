import axios, { AxiosError, AxiosRequestConfig } from 'axios';
import { getNativeRefreshToken, nativeTokens, setNativeRefreshToken } from './nativeSession';
import { t as translate, type TranslationKey } from './i18n';

function normalizeOrigin(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

// An explicit VITE_API_URL wins; otherwise fall back to the page's own origin
// in production (same-origin web deploy and the Electron desktop shell, which
// loads the app from http://localhost:4000) and to the local API in dev. An
// empty/whitespace value is treated as "not set" so the desktop build can
// override the web .env with a blank VITE_API_URL.
const configuredApiUrl = import.meta.env.VITE_API_URL?.trim();
const API_ORIGIN = normalizeOrigin(
  configuredApiUrl
    ? configuredApiUrl
    : import.meta.env.PROD
      ? window.location.origin
      : 'http://localhost:4000',
);

export const api = axios.create({
  baseURL: `${API_ORIGIN}/api`,
  withCredentials: true, // send the refresh-token cookie
});

// Access token is kept in memory only (never localStorage) to reduce XSS risk.
let accessToken: string | null = null;
export const setAccessToken = (token: string | null) => {
  accessToken = token;
};
export const getAccessToken = () => accessToken;

// Callbacks wired up by the auth store so api.ts stays decoupled from it.
let onTokenRefreshed: (token: string) => void = () => {};
let onAuthFailure: () => void = () => {};
export function registerAuthHandlers(handlers: {
  onTokenRefreshed: (token: string) => void;
  onAuthFailure: () => void;
}) {
  onTokenRefreshed = handlers.onTokenRefreshed;
  onAuthFailure = handlers.onAuthFailure;
}

api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  // Mobile app: the refresh token travels in a header instead of a cookie.
  const refresh = getNativeRefreshToken();
  if (refresh && (config.url ?? '').startsWith('/auth/')) {
    config.headers['X-Refresh-Token'] = refresh;
  }
  return config;
});

// Mobile app: remember a refresh token whenever the API hands out a new one.
api.interceptors.response.use((res) => {
  const token = (res.data as { refreshToken?: unknown } | null)?.refreshToken;
  if (nativeTokens && typeof token === 'string') setNativeRefreshToken(token);
  return res;
});

// --- Single-flight refresh: queue requests while a refresh is in progress ---
let refreshing: Promise<string> | null = null;

export async function refreshAccessToken(): Promise<string> {
  if (!refreshing) {
    refreshing = axios
      .post<{ accessToken: string; refreshToken?: string }>(`${API_ORIGIN}/api/auth/refresh`, null, {
        withCredentials: true,
        headers: getNativeRefreshToken() ? { 'X-Refresh-Token': getNativeRefreshToken()! } : undefined,
      })
      .then((res) => {
        if (nativeTokens && res.data.refreshToken) setNativeRefreshToken(res.data.refreshToken);
        const token = res.data.accessToken;
        setAccessToken(token);
        onTokenRefreshed(token);
        return token;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

api.interceptors.response.use(
  (res) => res,
  async (error: AxiosError) => {
    const original = error.config as AxiosRequestConfig & { _retry?: boolean };
    const url = original?.url ?? '';

    const isAuthRoute = url.includes('/auth/login') || url.includes('/auth/refresh') || url.includes('/auth/register');

    if (error.response?.status === 401 && !original._retry && !isAuthRoute) {
      original._retry = true;
      try {
        const token = await refreshAccessToken();
        original.headers = { ...original.headers, Authorization: `Bearer ${token}` };
        return api(original);
      } catch {
        onAuthFailure();
      }
    }
    return Promise.reject(error);
  },
);

// Normalises an API error into a human-readable message. When the backend
// returns field-level validation details, surface the first specific message
// (e.g. "Password must be at least 8 characters") instead of the generic one.
// Common server messages shown in the user's language.
const SERVER_MESSAGES: Record<string, TranslationKey> = {
  'Invalid credentials': 'errInvalidCredentials',
  'Too many attempts. Try again later.': 'errTooManyAttempts',
  'You are doing that too often.': 'errTooOften',
  'Too many requests, please slow down.': 'errTooManyRequests',
};

function localise(message: string): string {
  const key = SERVER_MESSAGES[message];
  return key ? translate(key) : message;
}

export function errorMessage(err: unknown, fallback = 'Something went wrong'): string {
  if (axios.isAxiosError(err)) {
    if (!err.response) return translate('errNetwork');
    const data = err.response?.data as
      | { error?: { message?: string; details?: Array<{ path?: string; message?: string }> } }
      | undefined;
    const detail = data?.error?.details?.[0]?.message;
    if (detail) return localise(detail);
    return localise(data?.error?.message ?? err.message ?? fallback);
  }
  return fallback;
}

export { API_ORIGIN };

/** Origin for links people share: the website, even inside the mobile app. */
export function publicOrigin(): string {
  return nativeTokens ? API_ORIGIN : window.location.origin;
}
