import { Button, Checkbox, Menu, Popover } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link, NavLink, matchPath, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useIsPhone } from '../hooks/useIsPhone';
import { useLogout } from '../hooks/useLogout';
import { can } from '../lib/access';
import { messages } from '../messages';
import { projectsQuery } from '../features/tasks/api';
import { validProjectIds } from '../features/tasks/filters';
import { SyncBands, SyncIndicator } from '../features/sync/SyncStatus';
import { NoticeBanner } from './NoticeBanner';
import type { Session } from '../shared';

const m = messages.nav;

/** ビルドで生成する第三者ライセンスの一覧（dist/third-party-notices.txt。third-party-notices.ts） */
export const NOTICES_URL = `${import.meta.env.BASE_URL}third-party-notices.txt`;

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

/**
 * プロジェクトの選択（複数選択可。設計 5.1・5.9）。「すべて」＝参照できる全プロジェクト。
 * 既定はアーカイブを除き、「アーカイブを含む」で切り替える。URL の project・archived に持つ。
 */
/** 選択の一覧の高さの上限（PC は 360px、低い画面・スマートフォンでは画面の半分まで） */
export const PICKER_LIST_STYLE = {
  maxHeight: 'min(50vh, 360px)',
  overflowY: 'auto',
} as const;

function ProjectPicker() {
  const [params, setParams] = useSearchParams();
  const t = messages.tasks.context;
  const archived = params.get('archived') === '1';
  const selected = (params.get('project') ?? '').split(',').filter(Boolean);
  const { data } = useQuery(projectsQuery);
  const all = data?.items ?? [];
  const visible = all.filter((p) => archived || !p.isArchived || selected.includes(p.id));
  // 参照できないプロジェクトが URL にあっても無視する（エラーにしない。5.9）
  const valid = validProjectIds(selected, all, archived);
  const set = (next: { project?: string[]; archived?: boolean }) => {
    const q = new URLSearchParams(params);
    if (next.project !== undefined) {
      if (next.project.length) q.set('project', next.project.join(','));
      else q.delete('project');
    }
    if (next.archived !== undefined) {
      if (next.archived) q.set('archived', '1');
      else q.delete('archived');
    }
    setParams(q, { replace: true });
  };
  const summary =
    valid.length === 0
      ? t.all(visible.length)
      : valid.length === 1
        ? (visible.find((p) => p.id === valid[0])?.name ?? t.selected(1))
        : t.selected(valid.length);
  return (
    <Popover position="bottom-start" withinPortal trapFocus>
      <Popover.Target>
        <Button
          variant="default"
          size="xs"
          aria-haspopup="dialog"
          aria-label={`${t.project}：${summary}`}
        >
          {t.project}：<bdi>{summary}</bdi> ▼
        </Button>
      </Popover.Target>
      <Popover.Dropdown aria-label={t.popupLabel}>
        {/* 件数が多くても画面に収まるよう、一覧だけに高さの上限を付けて中でスクロールさせる（BUG-006）。
            ［アーカイブを含む］と［選択を解除］は一覧の下に出したままにする。Tab で全件に届き、フォーカスした項目は自動でスクロールされる */}
        <div className="project-picker-list" style={PICKER_LIST_STYLE}>
          <Checkbox.Group value={valid} onChange={(v) => set({ project: v })}>
            <ul className="plain-list">
              {visible.map((p) => (
                <li key={p.id}>
                  <Checkbox
                    value={p.id}
                    label={<bdi>{p.isArchived ? `${p.name}${t.archivedSuffix}` : p.name}</bdi>}
                  />
                </li>
              ))}
            </ul>
          </Checkbox.Group>
        </div>
        <Checkbox
          mt="sm"
          label={t.includeArchived}
          checked={archived}
          onChange={(e) => set({ archived: e.currentTarget.checked })}
        />
        <Button mt="sm" size="compact-sm" variant="default" onClick={() => set({ project: [] })}>
          {t.clear}
        </Button>
      </Popover.Dropdown>
    </Popover>
  );
}

function ContextBar() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const mine = params.get('me') === '1';

  const toggle = () => {
    // ダッシュボードで押したときは、かんばんへ移って絞り込む（設計 5.1・11章）
    if (location.pathname === '/' && !mine) {
      void navigate('/kanban?me=1');
      return;
    }
    const next = new URLSearchParams(params);
    if (mine) next.delete('me');
    else next.set('me', '1');
    setParams(next, { replace: true });
  };

  return (
    <div className="context-bar" role="group" aria-label={messages.context.label}>
      <ProjectPicker />
      <Button variant={mine ? 'filled' : 'default'} size="xs" aria-pressed={mine} onClick={toggle}>
        {messages.context.mine}
      </Button>
      <SyncIndicator />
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
      {minimal ? null : <SyncBands />}
      {showContextBar ? <ContextBar /> : null}
      <main id="main" className="app-main">
        {children}
      </main>
      <footer className="app-footer" aria-label={messages.footer.label}>
        {/* 静的なテキスト（ビルドで生成。実装メモ 5.12）。画面の外なので通常のリンクで新しいタブに開く */}
        <a href={NOTICES_URL} target="_blank" rel="noopener noreferrer">
          {messages.footer.licenses}
          <span className="visually-hidden">{messages.footer.licensesNote}</span>
        </a>
      </footer>
      {!minimal && phone ? <PhoneTabBar /> : null}
    </>
  );
}
