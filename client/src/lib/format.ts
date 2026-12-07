import { formatDistanceToNowStrict, format } from 'date-fns';
import { ru, uk, es } from 'date-fns/locale';
import { t, useLocale } from './i18n';

function dfLocale() {
  const l = useLocale.getState().locale;
  return l === 'ru' ? ru : l === 'uk' ? uk : l === 'es' ? es : undefined;
}

// Compact relative time for feeds ("3m", "5h", "2d"), absolute after a week.
export function relativeTime(date: string | Date): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const diff = Date.now() - d.getTime();
  const week = 7 * 24 * 60 * 60 * 1000;
  if (diff > week) return format(d, 'd MMM', { locale: dfLocale() });
  const full = formatDistanceToNowStrict(d);
  // "3 minutes" -> "3m", "5 hours" -> "5h", etc. (unit letters per language)
  return full
    .replace(/ seconds?/, t('tsS'))
    .replace(/ minutes?/, t('tsM'))
    .replace(/ hours?/, t('tsH'))
    .replace(/ days?/, t('tsD'))
    .replace(/ months?/, t('tsMo'))
    .replace(/ years?/, t('tsY'));
}

export function fullDate(date: string | Date): string {
  return format(typeof date === 'string' ? new Date(date) : date, 'HH:mm · d MMM yyyy', { locale: dfLocale() });
}

export function joinedDate(date: string | Date): string {
  return `${t('joined')} ${format(typeof date === 'string' ? new Date(date) : date, 'LLLL yyyy', { locale: dfLocale() })}`;
}

export function compactNumber(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n % 1000 >= 100 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}
