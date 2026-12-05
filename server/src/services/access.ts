import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';
import { ApiError } from '../utils/apiError';

// Prisma `where` fragment that hides posts living in a private community from
// anyone who is not a member of it. Combine it with `AND: [...]`.
export function visiblePostsFilter(viewerId?: string): Prisma.PostWhereInput {
  const rules: Prisma.PostWhereInput[] = [{ communityId: null }, { community: { isPrivate: false } }];
  if (viewerId) rules.push({ community: { members: { some: { userId: viewerId } } } });
  return { OR: rules };
}

// Throws 404 (so existence is not revealed) when the post — or the post it is
// a reply to — belongs to a private community the viewer has not joined.
export async function assertPostVisible(postId: string, viewerId?: string) {
  const post = await prisma.post.findUnique({
    where: { id: postId },
    select: {
      communityId: true,
      community: { select: { isPrivate: true } },
      parent: { select: { communityId: true, community: { select: { isPrivate: true } } } },
    },
  });
  if (!post) throw ApiError.notFound('Post not found');

  const scopes = [
    { id: post.communityId, isPrivate: post.community?.isPrivate },
    { id: post.parent?.communityId, isPrivate: post.parent?.community?.isPrivate },
  ];
  for (const scope of scopes) {
    if (!scope.id || !scope.isPrivate) continue;
    if (!viewerId) throw ApiError.notFound('Post not found');
    const membership = await prisma.communityMember.findUnique({
      where: { communityId_userId: { communityId: scope.id, userId: viewerId } },
      select: { userId: true },
    });
    if (!membership) throw ApiError.notFound('Post not found');
  }
  return post;
}

// True when either user has blocked the other.
export async function isBlockedBetween(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const row = await prisma.block.findFirst({
    where: {
      OR: [
        { blockerId: a, blockedId: b },
        { blockerId: b, blockedId: a },
      ],
    },
    select: { blockerId: true },
  });
  return Boolean(row);
}
