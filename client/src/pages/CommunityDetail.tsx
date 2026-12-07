import { useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Gamepad2, Link2, Lock, MailOpen, MessageCircle, Send, Share2, Shield, ShieldOff, UserMinus, UserPlus, Users } from 'lucide-react';
import { api, errorMessage, publicOrigin } from '../lib/api';
import { getSocket } from '../lib/socket';
import { PageHeader } from '../components/PageHeader';
import { PostComposer } from '../components/PostComposer';
import { Feed } from '../components/Feed';
import { Avatar } from '../components/Avatar';
import { Spinner } from '../components/Spinner';
import { relativeTime } from '../lib/format';
import { Modal } from '../components/Modal';
import { useAuth } from '../store/auth';
import { useT } from '../lib/i18n';
import { toast } from '../store/toast';
import type { Community, CommunityMember, CommunityMessage, Post } from '../types';

type Tab = 'chat' | 'feed' | 'members';

export function CommunityDetail() {
  const { slug = '' } = useParams();
  const t = useT();
  const me = useAuth((st) => st.user);
  const [searchParams, setSearchParams] = useSearchParams();
  const inviteToken = searchParams.get('invite') || undefined;
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteLink, setInviteLink] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('chat');
  const [messages, setMessages] = useState<CommunityMessage[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout>>();

  const communityQuery = useQuery({
    queryKey: ['community', slug],
    queryFn: async () => (await api.get<{ community: Community }>(`/communities/${slug}`)).data.community,
    enabled: Boolean(slug),
  });
  const community = communityQuery.data;

  const members = useQuery({
    queryKey: ['community-members', slug],
    queryFn: async () =>
      (await api.get<{ items: CommunityMember[]; nextCursor: string | null }>(`/communities/${slug}/members`)).data.items,
    enabled: Boolean(slug) && tab === 'members' && Boolean(communityQuery.data && (!communityQuery.data.isPrivate || communityQuery.data.isMember)),
  });

  const isStaff = community?.role === 'OWNER' || community?.role === 'MODERATOR';

  async function openInvite() {
    setInviteOpen(true);
    setInviteBusy(true);
    setInviteLink('');
    try {
      const { data } = await api.post<{ invite: { token: string } }>(`/communities/${slug}/invites`);
      setInviteLink(`${publicOrigin()}/communities/${slug}?invite=${encodeURIComponent(data.invite.token)}`);
    } catch (err) {
      setInviteOpen(false);
      toast(errorMessage(err, 'Could not create invite'), 'error');
    } finally {
      setInviteBusy(false);
    }
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(inviteLink);
      toast(t('communityInviteCopied'), 'success');
    } catch {
      window.prompt(t('communityInviteCopy'), inviteLink);
    }
  }

  async function shareInvite() {
    try {
      await navigator.share({ title: community?.name, url: inviteLink });
    } catch {
      /* cancelled */
    }
  }

  async function removeMember(userId: string) {
    if (!window.confirm(t('communityRemoveConfirm'))) return;
    try {
      await api.delete(`/communities/${slug}/members/${userId}`);
      await queryClient.invalidateQueries({ queryKey: ['community-members', slug] });
      await queryClient.invalidateQueries({ queryKey: ['community', slug] });
    } catch (err) {
      toast(errorMessage(err, 'Could not remove member'), 'error');
    }
  }

  async function setRole(userId: string, role: 'MODERATOR' | 'MEMBER') {
    try {
      await api.patch(`/communities/${slug}/members/${userId}`, { role });
      await queryClient.invalidateQueries({ queryKey: ['community-members', slug] });
    } catch (err) {
      toast(errorMessage(err, 'Could not change role'), 'error');
    }
  }

  useEffect(() => {
    if (!community?.isMember) {
      setMessages([]);
      return;
    }
    let active = true;
    api
      .get<{ items: CommunityMessage[]; nextCursor: string | null }>(`/communities/${slug}/messages`)
      .then(({ data }) => {
        if (!active) return;
        setMessages([...data.items].reverse());
        setNextCursor(data.nextCursor);
        setTimeout(() => bottomRef.current?.scrollIntoView(), 40);
      })
      .catch(() => {});

    const socket = getSocket();
    socket?.emit('community:join', { communityId: community.id });
    const onMessage = (payload: { communityId: string; message: CommunityMessage }) => {
      if (payload.communityId !== community.id) return;
      setMessages((current) =>
        current.some((message) => message.id === payload.message.id)
          ? current
          : [...current, payload.message],
      );
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: 'smooth' }), 30);
    };
    const onTyping = (payload: { communityId: string }) => {
      if (payload.communityId !== community.id) return;
      setTyping(true);
      clearTimeout(typingTimer.current);
      typingTimer.current = setTimeout(() => setTyping(false), 1800);
    };
    socket?.on('community:message', onMessage);
    socket?.on('community:typing', onTyping);

    return () => {
      active = false;
      socket?.emit('community:leave', { communityId: community.id });
      socket?.off('community:message', onMessage);
      socket?.off('community:typing', onTyping);
    };
  }, [community?.id, community?.isMember, slug]);

  async function joinOrLeave() {
    if (!community) return;
    setError('');
    try {
      if (community.isMember) await api.delete(`/communities/${slug}/join`);
      else await api.post(`/communities/${slug}/join`, inviteToken ? { invite: inviteToken } : {});
      if (inviteToken) {
        searchParams.delete('invite');
        setSearchParams(searchParams, { replace: true });
      }
      await queryClient.invalidateQueries({ queryKey: ['community', slug] });
      await queryClient.invalidateQueries({ queryKey: ['communities'] });
    } catch (err) {
      setError(errorMessage(err, t('commMembershipFail')));
    }
  }

  async function sendMessage(e: React.FormEvent) {
    e.preventDefault();
    const content = text.trim();
    if (!content || sending) return;
    setText('');
    setSending(true);
    setError('');
    try {
      const { data } = await api.post<{ message: CommunityMessage }>(
        `/communities/${slug}/messages`,
        { content },
      );
      setMessages((current) =>
        current.some((message) => message.id === data.message.id) ? current : [...current, data.message],
      );
    } catch (err) {
      setText(content);
      setError(errorMessage(err, t('commSendFail')));
    } finally {
      setSending(false);
    }
  }

  async function loadOlder() {
    if (!nextCursor) return;
    const { data } = await api.get<{ items: CommunityMessage[]; nextCursor: string | null }>(
      `/communities/${slug}/messages`,
      { params: { cursor: nextCursor } },
    );
    setMessages((current) => [...[...data.items].reverse(), ...current]);
    setNextCursor(data.nextCursor);
  }

  if (communityQuery.isLoading || !community) return <Spinner />;

  return (
    <div className="min-w-0">
      <PageHeader
        title={community.name}
        subtitle={`${community.memberCount} ${t('commMembersCount')}${community.isPrivate ? ` · ${t('commPrivateTag')}` : ''}`}
        back
        right={
          <div className="flex items-center gap-2">
            {isStaff && (
              <button type="button" onClick={openInvite} className="btn-primary gap-1.5 px-3 text-sm">
                <UserPlus size={16} /> {t('communityInvite')}
              </button>
            )}
            {community.role !== 'OWNER' && (community.isMember || !community.isPrivate || inviteToken) && (
              <button type="button" onClick={joinOrLeave} className={community.isMember ? 'btn-outline px-3 text-sm' : 'btn-primary px-3 text-sm'}>
                {community.isMember ? t('commLeave') : inviteToken && community.isPrivate ? t('communityAcceptInvite') : t('commJoin')}
              </button>
            )}
          </div>
        }
      >
        <div className="grid grid-cols-3 border-t border-slate-200/60 dark:border-white/[0.06]">
          {([
            ['chat', MessageCircle, t('commChat')],
            ['feed', Gamepad2, t('commFeed')],
            ['members', Users, t('commMembers')],
          ] as [Tab, typeof Users, string][]).map(([value, Icon, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setTab(value)}
              className={`flex min-h-12 items-center justify-center gap-2 border-b-2 px-2 text-sm font-bold transition ${
                tab === value ? 'border-brand text-brand' : 'border-transparent text-slate-500'
              }`}
            >
              <Icon size={17} /> {label}
            </button>
          ))}
        </div>
      </PageHeader>

      {community.bannerUrl && (
        <img src={community.bannerUrl} alt="" className="h-32 w-full object-cover sm:h-40" />
      )}
      {!community.bannerUrl && (
        <div className="flex min-h-24 items-center gap-3 bg-gradient-to-br from-brand/15 via-transparent to-accent/15 px-4 py-4">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand to-accent text-xl font-extrabold text-white">
            {community.name.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <p className="font-extrabold">{community.name}</p>
            <p className="line-clamp-2 text-sm text-slate-500 dark:text-slate-400">
              {community.description || 'A place for the squad to talk, post and play.'}
            </p>
          </div>
        </div>
      )}

      {error && <p className="m-3 rounded-2xl bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-500/10 dark:text-red-300">{error}</p>}

      {tab === 'chat' && (
        community.isMember ? (
          <div className="flex min-h-[calc(100dvh-17rem)] flex-col">
            <div className="min-h-0 flex-1 px-3 py-3">
              {nextCursor && (
                <button type="button" onClick={loadOlder} className="mx-auto mb-3 block min-h-11 px-4 text-sm font-bold text-brand">
                  Load older messages
                </button>
              )}
              {messages.length === 0 && (
                <p className="py-10 text-center text-sm text-slate-500">{t('commChatEmpty')}</p>
              )}
              {messages.map((message) => (
                <div key={message.id} className="group flex gap-2.5 py-2">
                  <Avatar user={message.sender} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <p className="truncate text-sm font-extrabold">{message.sender.displayName}</p>
                      <span className="shrink-0 text-[11px] text-slate-400">{relativeTime(message.createdAt)}</span>
                    </div>
                    <p className="whitespace-pre-wrap break-words text-[15px] leading-6">{message.content}</p>
                  </div>
                </div>
              ))}
              {typing && <p className="py-1 text-sm text-slate-500">{t('commTyping')}</p>}
              <div ref={bottomRef} />
            </div>
            <form onSubmit={sendMessage} className="glass-strong sticky bottom-[calc(env(safe-area-inset-bottom)+4.2rem)] flex min-w-0 items-end gap-2 border-x-0 px-2 pb-2 pt-2 sm:px-3 sm:pb-3 lg:bottom-0">
              <textarea
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  getSocket()?.emit('community:typing', { communityId: community.id });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage(e);
                  }
                }}
                rows={1}
                maxLength={2000}
                placeholder={`${t('commMsgPh')} #${community.slug}`}
                className="input max-h-32 min-w-0 flex-1 resize-none rounded-2xl px-3"
              />
              <button type="submit" disabled={!text.trim() || sending} className="btn-primary h-11 w-11 shrink-0 p-0" aria-label={t('commSend')}>
                <Send size={18} />
              </button>
            </form>
          </div>
        ) : (
          <div className="flex min-h-[45dvh] flex-col items-center justify-center px-6 text-center">
            {community.isPrivate && inviteToken ? (
              <>
                <MailOpen size={30} className="mb-3 text-brand" />
                <h2 className="text-xl font-extrabold">{t('communityInvited')}</h2>
                <p className="mt-2 text-sm text-slate-500">{t('communityInvitedHint')}</p>
                <button type="button" onClick={joinOrLeave} className="btn-primary mt-5">{t('communityAcceptInvite')}</button>
              </>
            ) : community.isPrivate ? (
              <>
                <Lock size={30} className="mb-3 text-brand" />
                <h2 className="text-xl font-extrabold">{t('communityInviteOnly')}</h2>
                <p className="mt-2 text-sm text-slate-500">{t('communityInviteOnlyHint')}</p>
              </>
            ) : (
              <>
                <Lock size={30} className="mb-3 text-brand" />
                <h2 className="text-xl font-extrabold">{t('commJoinTitle')}</h2>
                <p className="mt-2 text-sm text-slate-500">{t('commJoinHint')}</p>
                <button type="button" onClick={joinOrLeave} className="btn-primary mt-5">{t('commJoin')}</button>
              </>
            )}
          </div>
        )
      )}

      {tab === 'feed' && (
        <div>
          {community.isMember && (
            <div className="card px-4 py-4">
              <PostComposer communityId={community.id} placeholder={`Share with ${community.name}`} compact />
            </div>
          )}
          <Feed
            queryKey={['community-feed', slug]}
            fetchPage={async (pageParam) => {
              const { data } = await api.get<{ items: Post[]; nextCursor: string | null }>(
                `/communities/${slug}/feed`,
                { params: { cursor: pageParam } },
              );
              return { items: data.items, next: data.nextCursor };
            }}
            emptyText={t('commFeedEmpty')}
          />
        </div>
      )}

      {tab === 'members' && community.isPrivate && !community.isMember && (
        <p className="px-6 py-12 text-center text-sm text-slate-500">{t('communityMembersPrivate')}</p>
      )}

      {tab === 'members' && (!community.isPrivate || community.isMember) && (
        members.isLoading ? <Spinner /> : (
          <div className="divide-y divide-slate-200/70 dark:divide-white/[0.07]">
            {(members.data ?? []).map((member) => (
              <div key={member.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
                <Avatar user={member} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-extrabold">{member.displayName}</p>
                  <p className="truncate text-sm text-slate-500">@{member.username}</p>
                </div>
                <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-bold text-slate-600 dark:bg-white/[0.07] dark:text-slate-300">
                  {member.role.toLowerCase()}
                </span>
                {community.role === 'OWNER' && member.id !== me?.id && member.role !== 'OWNER' && (
                  <button
                    type="button"
                    className="icon-button"
                    title={member.role === 'MODERATOR' ? t('communityUnmakeMod') : t('communityMakeMod')}
                    aria-label={member.role === 'MODERATOR' ? t('communityUnmakeMod') : t('communityMakeMod')}
                    onClick={() => setRole(member.id, member.role === 'MODERATOR' ? 'MEMBER' : 'MODERATOR')}
                  >
                    {member.role === 'MODERATOR' ? <ShieldOff size={17} /> : <Shield size={17} />}
                  </button>
                )}
                {isStaff &&
                  member.id !== me?.id &&
                  member.role !== 'OWNER' &&
                  (member.role !== 'MODERATOR' || community.role === 'OWNER') && (
                    <button
                      type="button"
                      className="icon-button text-red-600"
                      title={t('communityRemove')}
                      aria-label={t('communityRemove')}
                      onClick={() => removeMember(member.id)}
                    >
                      <UserMinus size={17} />
                    </button>
                  )}
              </div>
            ))}
          </div>
        )
      )}

      <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title={t('communityInviteTitle')}>
        <div className="space-y-4">
          <p className="text-sm text-slate-500">{t('communityInviteHint')}</p>
          {inviteBusy ? (
            <Spinner />
          ) : (
            <>
              <div className="search-field">
                <Link2 size={17} className="shrink-0 text-stone-500" />
                <input readOnly value={inviteLink} onFocus={(e) => e.currentTarget.select()} className="w-full min-w-0 bg-transparent text-sm font-semibold outline-none" />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={copyInvite} className="btn-primary flex-1 gap-2">
                  <Copy size={16} /> {t('communityInviteCopy')}
                </button>
                {'share' in navigator && (
                  <button type="button" onClick={shareInvite} className="btn-outline flex-1 gap-2">
                    <Share2 size={16} /> {t('communityInviteShare')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}
