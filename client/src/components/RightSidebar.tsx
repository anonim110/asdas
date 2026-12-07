import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Lock, Search, Users } from 'lucide-react';
import { api } from '../lib/api';
import { compactNumber } from '../lib/format';
import { Avatar } from './Avatar';
import { FollowButton } from './FollowButton';
import { UserName } from './UserName';
import type { Community, Trend, UserSummary } from '../types';
import { useT } from '../lib/i18n';

export function RightSidebar({ hidden }: { hidden?: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(id);
  }, [q]);

  // Live people search while typing.
  const { data: liveUsers } = useQuery({
    queryKey: ['rail-search', debounced],
    queryFn: async () =>
      (await api.get<{ users: UserSummary[] }>('/search', { params: { q: debounced, type: 'users', limit: 6 } })).data.users,
    enabled: debounced.length >= 2,
    staleTime: 30_000,
  });

  const { data: myCommunities } = useQuery({
    queryKey: ['communities', 'mine', 'rail'],
    queryFn: async () => (await api.get<{ items: Community[] }>('/communities/mine')).data.items,
    staleTime: 60_000,
  });

  const { data: trends } = useQuery({
    queryKey: ['trends'],
    queryFn: async () => (await api.get<{ trends: Trend[] }>('/trends')).data.trends,
    staleTime: 60_000,
  });

  const { data: suggestions } = useQuery({
    queryKey: ['suggestions'],
    queryFn: async () => (await api.get<{ users: UserSummary[] }>('/users/suggestions')).data.users,
    staleTime: 60_000,
  });

  if (hidden) return null;

  return (
    <aside className="right-rail sticky top-0 hidden h-screen w-[350px] shrink-0 overflow-y-auto bg-[#eeeae0] px-6 py-5 lg:block dark:bg-[#0d0d0b]">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
        }}
        className="right-rail-search sticky top-0 z-10 bg-[#eeeae0] pb-5 dark:bg-[#0d0d0b]"
      >
        <div className="relative">
          <div className="search-field">
            <Search size={17} className="text-stone-500" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onFocus={() => setFocused(true)}
              onBlur={() => setTimeout(() => setFocused(false), 150)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setQ('');
                  (e.target as HTMLInputElement).blur();
                }
              }}
              placeholder={t('railSearchPh')}
              className="w-full bg-transparent text-sm font-semibold outline-none placeholder:text-stone-500"
            />
          </div>
          {focused && debounced.length >= 2 && (
            <div className="panel absolute inset-x-0 top-full z-20 mt-2 overflow-hidden py-1">
              {(liveUsers ?? []).map((user) => (
                <Link
                  key={user.id}
                  to={`/${user.username}`}
                  className="flex items-center gap-3 px-3 py-2 transition-colors hover:bg-stone-100 dark:hover:bg-white/[0.06]"
                >
                  <Avatar user={user} size="sm" linkable={false} />
                  <span className="min-w-0 flex-1">
                    <UserName user={user} className="max-w-full leading-tight" compact />
                    <span className="block truncate text-xs font-semibold text-stone-500">@{user.username}</span>
                  </span>
                </Link>
              ))}
              {liveUsers && liveUsers.length === 0 && (
                <p className="px-3 py-2 text-sm text-stone-500">{t('railNoPeople')}</p>
              )}
              <button
                type="submit"
                className="flex w-full items-center gap-2 border-t border-stone-200 px-3 py-2.5 text-left text-sm font-bold text-brand dark:border-white/10"
              >
                <Search size={15} /> {t('railSearchAll')} «{q.trim()}»
              </button>
            </div>
          )}
        </div>
      </form>

      {!!myCommunities?.length && (
        <section className="rail-section mb-6 border-t-2 border-stone-950 py-4 dark:border-stone-100">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs font-black uppercase tracking-[0.14em] text-stone-500">{t('railMyCommunities')}</h2>
            <Link to="/communities" className="flex items-center text-xs font-bold text-brand">
              {t('railAll')} <ChevronRight size={14} />
            </Link>
          </div>
          {myCommunities.slice(0, 4).map((c) => (
            <Link
              key={c.id}
              to={`/communities/${c.slug}`}
              className="flex items-center gap-3 rounded-xl px-1 py-2 transition-colors hover:bg-stone-100 dark:hover:bg-white/[0.05]"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand/10 text-sm font-black text-brand">
                {c.avatarUrl ? <img src={c.avatarUrl} alt="" className="h-full w-full rounded-xl object-cover" /> : c.name.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1 truncate text-sm font-extrabold">
                  {c.name} {c.isPrivate && <Lock size={12} className="shrink-0 text-stone-400" />}
                </span>
                <span className="flex items-center gap-1 text-xs font-semibold text-stone-500">
                  <Users size={12} /> {c.memberCount}
                </span>
              </span>
            </Link>
          ))}
        </section>
      )}

      {!!suggestions?.length && (
        <section className="rail-section border-t-2 border-stone-950 py-4 dark:border-stone-100">
          <h2 className="mb-3 text-xs font-black uppercase tracking-[0.14em] text-stone-500">
            {t('whoToFollow')}
          </h2>
          <div>
            {suggestions.map((user) => (
              <div
                key={user.id}
                className="flex items-center gap-3 border-b border-stone-300 py-3 last:border-b-0 dark:border-white/10"
              >
                <Avatar user={user} size="sm" />
                <Link to={`/${user.username}`} className="min-w-0 flex-1">
                  <UserName user={user} className="max-w-full leading-tight" compact />
                  <p className="truncate text-xs font-semibold text-stone-500">@{user.username}</p>
                </Link>
                <FollowButton username={user.username} initialFollowing={!!user.isFollowing} small />
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="rail-section mt-6 border-t-2 border-stone-950 py-4 dark:border-stone-100">
        <h2 className="mb-3 text-xs font-black uppercase tracking-[0.14em] text-stone-500">
          {t('trendsForYou')}
        </h2>

        {!trends?.length && (
          <p className="border-b border-stone-300 pb-4 text-sm leading-5 text-stone-500 dark:border-white/10">
            {t('railNoTrends')}
          </p>
        )}

        {trends?.map((trend, index) => (
          <Link
            key={trend.tag}
            to={`/hashtag/${trend.tag}`}
            className="grid grid-cols-[2rem_1fr_auto] items-start gap-2 border-b border-stone-300 py-3 transition-colors hover:text-brand dark:border-white/10"
          >
            <span className="pt-0.5 text-xs font-black tabular-nums text-stone-400">
              {String(index + 1).padStart(2, '0')}
            </span>
            <span className="min-w-0">
              <span className="block truncate font-black">#{trend.tag}</span>
              <span className="block text-xs font-semibold text-stone-500">{t('railTrending')}</span>
            </span>
            <span className="pt-0.5 text-xs font-semibold tabular-nums text-stone-500">
              {compactNumber(trend.count)}
            </span>
          </Link>
        ))}
      </section>

      <p className="mt-7 border-t border-stone-300 pt-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-stone-500 dark:border-white/10">
        Murmur · {t('railTagline')}
      </p>
    </aside>
  );
}
