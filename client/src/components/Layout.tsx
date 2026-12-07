import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { MobileEnhancements } from './MobileEnhancements';
import { CallOverlay } from './CallOverlay';
import { TabBar } from './TabBar';
import { NativeTabBar, hasNativeTabBar, setNativeTabBarSpace } from '../lib/nativeTabBar';
import { isIOS } from '../lib/platform';
import { haptic } from '../lib/haptics';
import {
  Home,
  Hash,
  Bell,
  Mail,
  Bookmark,
  User,
  Settings,
  Feather,
  LogOut,
  MoreHorizontal,
  Search,
  Users,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import { useAuth } from '../store/auth';
import { useRealtime } from '../store/realtime';
import { useT } from '../lib/i18n';
import { toast } from '../store/toast';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import { Dismiss } from './Dismiss';
import { PostComposer } from './PostComposer';
import { ThemeToggle } from './ThemeToggle';
import { RightSidebar } from './RightSidebar';
import { ScrollToTop } from './ScrollToTop';
import { RealtimeBridge } from './RealtimeBridge';
import { QuickSearch } from './QuickSearch';
import { UserName } from './UserName';

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
  badge?: number;
}

export function Layout() {
  const t = useT();
  const user = useAuth((s) => s.user);
  const logout = useAuth((s) => s.logout);
  const navigate = useNavigate();
  const location = useLocation();
  const { notifUnread, dmUnread } = useRealtime();
  const [compose, setCompose] = useState(false);
  const [menu, setMenu] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  // Desktop: the sidebar can be folded down to icons (remembered).
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('sidebar-collapsed') === '1';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
  }, [collapsed]);
  function toggleSidebar() {
    setCollapsed((c) => {
      try {
        localStorage.setItem('sidebar-collapsed', c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });
  }
  const [quickSearch, setQuickSearch] = useState(false);

  const isMessagesRoute = location.pathname.startsWith('/messages');
  const isChatRoute = /^\/messages\/[^/]+/.test(location.pathname);
  const queryClient = useQueryClient();

  // Tapping the tab you're already on scrolls to the top; tapping again at the top refreshes.
  function onTabTap(to: string, e: React.MouseEvent) {
    haptic('light');
    if (location.pathname !== to) return;
    e.preventDefault();
    if (window.scrollY > 4) window.scrollTo({ top: 0, behavior: 'smooth' });
    else void queryClient.refetchQueries({ type: 'active' });
  }
  // ── Real iOS tab bar (iPhone app) ──────────────────────────────────────
  const nativeTabs = hasNativeTabBar();
  const nativeItems = [
    { id: '/home', title: t('navHome'), icon: 'house' },
    { id: '/notifications', title: t('navAlerts'), icon: 'bell' },
    { id: '/messages', title: t('navMessages'), icon: 'bubble.left.and.bubble.right' },
    { id: 'more', title: t('navMore'), icon: 'person.crop.circle' },
    { id: '/explore', title: t('navExplore'), icon: 'magnifyingglass', search: true },
  ];
  const nativeActive =
    nativeItems.find((i) => i.id.startsWith('/') && (location.pathname === i.id || location.pathname.startsWith(`${i.id}/`)))?.id ?? null;
  const nativeSignature = nativeItems.map((i) => i.id + i.title).join('|');
  const nativeState = useRef({ active: nativeActive, pathname: location.pathname });
  nativeState.current = { active: nativeActive, pathname: location.pathname };

  useEffect(() => {
    if (!nativeTabs) return;
    let handle: { remove: () => Promise<void> } | undefined;
    void NativeTabBar.configure({ items: nativeItems, selected: nativeState.current.active })
      .then(({ height }) => setNativeTabBarSpace(height))
      .catch(() => undefined);
    void NativeTabBar.addListener('select', ({ id, reselect }) => {
      if (id === 'more') {
        setMobileMenu(true);
        // "More" opens a sheet, it is not a page: keep the current tab selected.
        void NativeTabBar.select({ id: nativeState.current.active });
        return;
      }
      if (reselect || nativeState.current.pathname === id) {
        if (window.scrollY > 4) window.scrollTo({ top: 0, behavior: 'smooth' });
        else void queryClient.refetchQueries({ type: 'active' });
        return;
      }
      navigate(id);
    }).then((h) => (handle = h));
    return () => void handle?.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nativeTabs, nativeSignature]);

  useEffect(() => {
    if (nativeTabs) void NativeTabBar.select({ id: nativeActive });
  }, [nativeTabs, nativeActive]);

  useEffect(() => {
    if (nativeTabs) void NativeTabBar.setBadges({ badges: { '/notifications': notifUnread, '/messages': dmUnread } });
  }, [nativeTabs, notifUnread, dmUnread]);

  useEffect(() => {
    if (!nativeTabs) return;
    void NativeTabBar.setHidden({ hidden: isChatRoute })
      .then(({ height }) => height && setNativeTabBarSpace(height))
      .catch(() => undefined);
  }, [nativeTabs, isChatRoute]);

  const showMobileComposer = !isChatRoute && location.pathname !== '/home' && !isMessagesRoute;

  useEffect(() => {
    const openSearch = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.isContentEditable;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setQuickSearch(true);
      } else if (!typing && event.key === '/') {
        event.preventDefault();
        setQuickSearch(true);
      }
    };

    window.addEventListener('keydown', openSearch);
    return () => window.removeEventListener('keydown', openSearch);
  }, []);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const path = (event as CustomEvent<string>).detail;
      if (typeof path === 'string') navigate(path);
    };

    window.addEventListener('murmur:navigate', onNavigate);
    return () => window.removeEventListener('murmur:navigate', onNavigate);
  }, [navigate]);

  if (!user) return null;

  const items: NavItem[] = [
    { to: '/home', label: t('navHome'), icon: Home },
    { to: '/explore', label: t('navExplore'), icon: Hash },
    { to: '/notifications', label: t('navNotifications'), icon: Bell, badge: notifUnread },
    { to: '/messages', label: t('navMessages'), icon: Mail, badge: dmUnread },
    { to: '/communities', label: t('navCommunities'), icon: Users },
    { to: '/bookmarks', label: t('navBookmarks'), icon: Bookmark },
    { to: `/${user.username}`, label: t('navProfile'), icon: User },
    { to: '/settings', label: t('navSettings'), icon: Settings },
  ];

  const mobileItems = items.filter((item) =>
    ['/home', '/explore', '/notifications', '/messages'].includes(item.to),
  );

  return (
    <div className="mx-auto flex min-h-dvh w-full min-w-0 max-w-[1320px] justify-center overflow-x-clip">
      <RealtimeBridge />
      <MobileEnhancements disabled={isChatRoute} />
      <CallOverlay />

      <header className="desk-sidebar sticky top-0 hidden h-screen w-[78px] shrink-0 flex-col justify-between border-r border-stone-300 bg-[#eeeae0] px-2 py-4 dark:border-white/10 dark:bg-[#0d0d0b] lg:flex xl:w-[248px] xl:px-4">
        <div className="desk-sidebar-inner flex h-full flex-col justify-between">
        <div>
          <NavLink
            to="/home"
            className="mb-5 flex h-11 items-center gap-3 px-2 text-stone-950 dark:text-stone-50"
            aria-label="Murmur home"
          >
            <span className="desk-brand-mark flex h-8 w-8 items-center justify-center bg-brand text-white">
              <Feather size={18} strokeWidth={2.4} />
            </span>
            <span className="hidden text-2xl font-black tracking-[-0.055em] xl:inline">Murmur</span>
          </NavLink>

          <nav className="flex flex-col gap-0.5">
            {items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={(e) => onTabTap(item.to, e)}
                className={({ isActive }) =>
                  `desk-nav-item group relative flex min-h-12 items-center gap-3 border-l-2 px-3 py-2.5 text-[15px] transition-colors xl:w-full ${
                    isActive ? 'is-active ' : ''
                  }${
                    isActive
                      ? 'border-brand font-black text-stone-950 dark:text-white'
                      : 'border-transparent font-semibold text-stone-600 hover:border-stone-400 hover:text-stone-950 dark:text-stone-400 dark:hover:border-stone-600 dark:hover:text-white'
                  }`
                }
              >
                <span className="relative shrink-0">
                  <item.icon size={22} strokeWidth={2.1} />
                  {!!item.badge && item.badge > 0 && (
                    <span className="absolute -right-2 -top-2 min-w-[17px] bg-brand px-1 text-center text-[10px] font-black leading-[17px] text-white">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  )}
                </span>
                <span className="hidden truncate xl:inline">{item.label}</span>
              </NavLink>
            ))}

            <button
              type="button"
              onClick={() => setQuickSearch(true)}
              className="desk-nav-item flex min-h-12 items-center gap-3 border-l-2 border-transparent px-3 py-2.5 text-[15px] font-semibold text-stone-600 transition-colors hover:border-stone-400 hover:text-stone-950 dark:text-stone-400 dark:hover:border-stone-600 dark:hover:text-white"
            >
              <Search size={22} strokeWidth={2.1} />
              <span className="hidden xl:inline">{t('navSearch')}</span>
            </button>

            <div className="desk-divider mt-1 border-t border-stone-300 pt-2 dark:border-white/10">
              <ThemeToggle withLabel />
              <button
                type="button"
                onClick={toggleSidebar}
                className="desk-nav-item hidden min-h-11 w-full items-center gap-3 border-l-2 border-transparent px-3 py-2 text-stone-600 transition-colors hover:text-stone-950 dark:text-stone-400 dark:hover:text-white xl:flex"
                title={collapsed ? t('sidebarExpand') : t('sidebarCollapse')}
                aria-label={collapsed ? t('sidebarExpand') : t('sidebarCollapse')}
              >
                {collapsed ? <PanelLeftOpen size={21} /> : <PanelLeftClose size={21} />}
                <span className="hidden text-[15px] font-semibold xl:inline">{t('sidebarCollapse')}</span>
              </button>
            </div>
          </nav>

          <button
            onClick={() => setCompose(true)}
            className="btn-primary mt-5 h-11 w-11 px-0 xl:w-full xl:px-5"
          >
            <Feather size={19} className="xl:hidden" />
            <span className="hidden xl:inline">{t('post')}</span>
          </button>
        </div>

        <div className="desk-divider relative border-t border-stone-300 pt-3 dark:border-white/10">
          <button
            onClick={() => setMenu((open) => !open)}
            className="desk-account flex min-h-14 w-full items-center gap-3 px-2 text-left transition-colors hover:bg-stone-200/70 dark:hover:bg-white/[0.04]"
          >
            <Avatar user={user} linkable={false} />
            <div className="hidden min-w-0 flex-1 xl:block">
              <UserName user={user} className="max-w-full" compact />
              <p className="truncate text-xs font-semibold text-stone-500">@{user.username}</p>
            </div>
            <MoreHorizontal className="hidden xl:block" size={18} />
          </button>

          {menu && <Dismiss onDismiss={() => setMenu(false)} />}
          {menu && (
            <div className="panel absolute bottom-16 left-0 z-10 w-64 overflow-hidden py-1">
              <button
                onClick={async () => {
                  await logout();
                  toast(t('signedOut'), 'info');
                  navigate('/login');
                }}
                className="flex w-full items-center gap-2 px-4 py-3 text-left font-bold transition-colors hover:bg-stone-100 dark:hover:bg-white/[0.05]"
              >
                <LogOut size={18} /> {t('logOut')} @{user.username}
              </button>
            </div>
          )}
        </div>
        </div>
      </header>

      <main
        className={`app-main min-h-dvh min-w-0 w-full border-r border-stone-300 bg-[#f7f4ec] dark:border-white/10 dark:bg-[#151512] lg:border-l-0 ${
          isMessagesRoute ? 'max-w-[1100px]' : 'max-w-[680px]'
        }`}
      >
        <div
          key={location.pathname}
          className={`min-w-0 animate-page-enter ${isChatRoute ? '' : 'mobile-content-pad lg:pb-0'}`}
        >
          <Outlet />
        </div>
      </main>

      <RightSidebar hidden={isMessagesRoute} />

      {!isChatRoute && !nativeTabs && (
        <nav className="mobile-nav fixed inset-x-0 bottom-0 z-40 lg:hidden" aria-label="Main">
          <TabBar
            liquid={isIOS()}
            items={mobileItems.map((item) => ({
              ...item,
              label: item.to === '/notifications' ? t('navAlerts') : item.label,
            }))}
            onReselect={onTabTap}
            sideLabel={t('navMore')}
            onSide={() => {
              haptic('light');
              setMobileMenu(true);
            }}
            side={<Avatar user={user} size="sm" linkable={false} />}
          />
        </nav>
      )}

      {showMobileComposer && (
        <button
          onClick={() => {
            haptic('medium');
            setCompose(true);
          }}
          className="btn-primary mobile-fab fixed bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] right-3 z-40 h-12 w-12 px-0 lg:hidden"
          aria-label="Create post"
          data-glass="square.and.pencil"
          data-glass-tint="brand"
          data-glass-size="20"
        >
          <Feather size={20} />
        </button>
      )}

      {!isChatRoute && <ScrollToTop />}

      <Modal open={compose} onClose={() => setCompose(false)} title="">
        <PostComposer autoFocus onPosted={() => setCompose(false)} />
      </Modal>

      <Modal open={mobileMenu} onClose={() => setMobileMenu(false)} title={t('yourMurmur')}>
        <div className="-mx-4 -mb-4">
          {[
            { to: `/${user.username}`, label: t('navProfile'), icon: User },
            { to: '/communities', label: t('navCommunities'), icon: Users },
            { to: '/bookmarks', label: t('navBookmarks'), icon: Bookmark },
            { to: '/settings', label: t('navSettings'), icon: Settings },
          ].map((item) => (
            <button
              key={item.to}
              type="button"
              onClick={() => {
                setMobileMenu(false);
                navigate(item.to);
              }}
              className="flex min-h-14 w-full items-center gap-3 border-t border-stone-200 px-4 text-left font-bold transition-colors hover:bg-stone-100 dark:border-white/10 dark:hover:bg-white/[0.04]"
            >
              <item.icon size={20} />
              {item.label}
            </button>
          ))}
        </div>
      </Modal>

      <QuickSearch open={quickSearch} onClose={() => setQuickSearch(false)} />
    </div>
  );
}
