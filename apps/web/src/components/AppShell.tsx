import { Button, Menu } from '@mantine/core';
import type { ReactNode } from 'react';
import { Link, NavLink, matchPath, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useIsPhone } from '../hooks/useIsPhone';
import { useLogout } from '../hooks/useLogout';
import { can } from '../lib/access';
import { messages } from '../messages';
import { NoticeBanner } from './NoticeBanner';
import type { Session } from '../shared';

const m = messages.nav;

/** 管理メニュー（管理者のみ。PC のみ。設計 5.1） */
export const ADMIN_LINKS = [
  { to: '/admin/csv-import', label: m.csvImport },
  { to: '/admin/users', label: m.users },
  { to: '/admin/settings', label: m.settings },
  { to: '/admin/notices', label: m.notices },
] as const;

const MAIN_LINKS = [
  { to: '/', label: m.dashboard, tab: m.tabDashboard, end: true },
  { to: '/tasks', label: m.tasks, tab: m.tabTasks, end: false },
  { to: '/kanban', label: m.kanban, tab: m.tabKanban, end: false },
  { to: '/gantt', label: m.gantt, tab: m.tabGantt, end: false },
  { to: '/projects', label: m.projects, tab: null, end: false },
] as const;

/** コンテキストバーを出す画面（SCR-05・06・07・08 だけ。設計 5.1） */
const CONTEXT_BAR_PATHS = ['/', '/tasks', '/kanban', '/gantt'];

function ContextBar() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const mine = params.get('mine') === '1';

  const toggle = () => {
    // ダッシュボードで押したときは、かんばんへ移って絞り込む（設計 5.1・11章）
    if (location.pathname === '/' && !mine) {
      void navigate('/kanban?mine=1');
      return;
    }
    const next = new URLSearchParams(params);
    if (mine) next.delete('mine');
    else next.set('mine', '1');
    setParams(next, { replace: true });
  };

  return (
    <div className="context-bar" role="group" aria-label={messages.context.label}>
      <Button variant={mine ? 'filled' : 'default'} size="xs" aria-pressed={mine} onClick={toggle}>
        {messages.context.mine}
      </Button>
    </div>
  );
}

function UserMenu({ session, phone }: { session: Session; phone: boolean }) {
  const logout = useLogout();
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <Button
          variant="subtle"
          className="app-user"
          aria-label={`${messages.user.menu}（${session.user.displayName}）`}
          title={session.user.displayName}
          size={phone ? 'md' : 'sm'}
        >
          {session.user.displayName}
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item component={Link} to="/password">
          {messages.user.changePassword}
        </Menu.Item>
        <Menu.Item onClick={() => logout.mutate()}>{messages.user.logout}</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

function MinimalHeader() {
  const logout = useLogout();
  return (
    <header className="app-header">
      <span className="app-brand">{messages.appName}</span>
      <Button variant="subtle" className="app-user" onClick={() => logout.mutate()}>
        {messages.user.logout}
      </Button>
    </header>
  );
}

function PcHeader({ session }: { session: Session }) {
  return (
    <header className="app-header">
      <Link to="/" className="app-brand">
        {messages.appName}
      </Link>
      <nav className="app-nav" aria-label={m.label}>
        {MAIN_LINKS.map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end}>
            {l.label}
          </NavLink>
        ))}
        {can(session.user.role, 55) ? (
          <Menu withinPortal>
            <Menu.Target>
              <button type="button" className="nav-menu-button">
                {m.admin} ▼
              </button>
            </Menu.Target>
            <Menu.Dropdown>
              {ADMIN_LINKS.map((l) => (
                <Menu.Item key={l.to} component={Link} to={l.to}>
                  {l.label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
        ) : null}
      </nav>
      <UserMenu session={session} phone={false} />
    </header>
  );
}

function PhoneHeader({ session }: { session: Session }) {
  return (
    <header className="app-header">
      <Link to="/" className="app-brand">
        {messages.appName}
      </Link>
      <UserMenu session={session} phone />
    </header>
  );
}

function PhoneTabBar() {
  const logout = useLogout();
  return (
    <nav className="tabbar" aria-label={m.label}>
      {MAIN_LINKS.filter((l) => l.tab !== null).map((l) => (
        <NavLink key={l.to} to={l.to} end={l.end}>
          {l.tab}
        </NavLink>
      ))}
      <Menu position="top-end" withinPortal>
        <Menu.Target>
          <button type="button">{m.tabMore}</button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item component={Link} to="/projects">
            {m.projects}
          </Menu.Item>
          <Menu.Item component={Link} to="/password">
            {messages.user.changePassword}
          </Menu.Item>
          <Menu.Item onClick={() => logout.mutate()}>{messages.user.logout}</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </nav>
  );
}

/**
 * アプリの枠組み（DES-100）。
 * - minimal：ログイン後の制限状態（第二要素の確認・初回変更・登録）。ナビゲーションを出さず「ログアウト」だけ。
 * - PC：上部のナビゲーション。スマートフォン：上部バー（利用者メニュー）＋下部タブ。
 */
export function AppShell({
  session,
  minimal,
  children,
}: {
  session: Session;
  minimal: boolean;
  children: ReactNode;
}) {
  const phone = useIsPhone();
  const location = useLocation();
  const showContextBar =
    !minimal && CONTEXT_BAR_PATHS.some((p) => matchPath({ path: p, end: true }, location.pathname));

  return (
    <>
      <a className="skip-link" href="#main">
        {messages.skipToMain}
      </a>
      <NoticeBanner />
      {minimal ? (
        <MinimalHeader />
      ) : phone ? (
        <PhoneHeader session={session} />
      ) : (
        <PcHeader session={session} />
      )}
      {showContextBar ? <ContextBar /> : null}
      <main id="main" className="app-main">
        {children}
      </main>
      {!minimal && phone ? <PhoneTabBar /> : null}
    </>
  );
}
