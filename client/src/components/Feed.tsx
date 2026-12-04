import { useInfiniteQuery } from '@tanstack/react-query';
import { MessageSquareDashed, AlertTriangle } from 'lucide-react';
import { useIntersection } from '../hooks/useIntersection';
import { PostCard } from './PostCard';
import { useT } from '../lib/i18n';
import { PostSkeletonList } from './PostSkeleton';
import { EmptyState } from './EmptyState';
import { Spinner } from './Spinner';
import type { Post } from '../types';
import type { LucideIcon } from 'lucide-react';

interface PageResult {
  items: Post[];
  next: string | number | null;
}

interface Props {
  queryKey: unknown[];
  fetchPage: (pageParam: string | number | undefined) => Promise<PageResult>;
  initialPageParam?: string | number;
  emptyText?: string;
  emptyIcon?: LucideIcon;
  subscribeRealtime?: boolean;
}

// Generic cursor/page-based infinite feed shared by Home, Explore, Profile,
// Bookmarks, Hashtag and Search.
export function Feed({ queryKey, fetchPage, initialPageParam, emptyText = 'Nothing here yet.', emptyIcon, subscribeRealtime }: Props) {
  const t = useT();
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage(pageParam as string | number | undefined),
    initialPageParam,
    getNextPageParam: (last) => last.next ?? undefined,
  });

  const canLoadMore = query.hasNextPage && !query.isFetchingNextPage && !query.isFetchNextPageError;
  const sentinelRef = useIntersection(() => {
    if (canLoadMore) void query.fetchNextPage();
  }, canLoadMore);

  if (query.isLoading) return <PostSkeletonList />;
  if (query.isError && !query.data)
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Couldn't load posts"
        subtitle="Something went wrong. Check your connection and try again."
      >
        <button onClick={() => query.refetch()} className="btn-outline">
          Retry
        </button>
      </EmptyState>
    );

  const posts = query.data?.pages.flatMap((p) => p.items) ?? [];
  // De-duplicate (reposts of the same original can appear across pages).
  const seen = new Set<string>();
  const unique = posts.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });

  if (unique.length === 0)
    return <EmptyState icon={emptyIcon ?? MessageSquareDashed} title={emptyText} />;

  return (
    <div>
      {unique.map((post, index) => (
        <PostCard key={post.id} post={post} index={index} subscribeRealtime={subscribeRealtime} />
      ))}
      <div ref={sentinelRef} />
      {query.isFetchingNextPage && <Spinner />}
      {query.isFetchNextPageError && (
        <div className="py-6 text-center" role="status">
          <p className="mb-2 text-sm text-gray-500">Couldn’t load more posts.</p>
          <button type="button" onClick={() => void query.fetchNextPage()} className="btn-outline">
            Retry
          </button>
        </div>
      )}
      {!query.hasNextPage && <p className="py-8 text-center text-sm text-gray-500">{t('caughtUp')}</p>}
    </div>
  );
}
