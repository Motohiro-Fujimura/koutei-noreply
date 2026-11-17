import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import {
  jsonResponse,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubSession,
} from '../test/helpers';

beforeEach(() => setPhone(false));
afterEach(() => {
  vi.unstubAllGlobals();
  setPhone(false);
});

describe('アプリの枠組み（PC）', () => {
  it('担当者：ナビゲーションを出し、現在地に aria-current、「管理」は出さない', async () => {
    stubSession(makeSession('member'));
    renderApp('/tasks');
    const nav = await screen.findByRole('navigation', { name: messages.nav.label });
    expect(within(nav).getByRole('link', { name: messages.nav.tasks })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: messages.nav.dashboard })).not.toHaveAttribute(
      'aria-current',
    );
    expect(within(nav).queryByText(new RegExp(messages.nav.admin))).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'タスク一覧' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: new RegExp(messages.user.menu) })).toHaveTextContent(
      '山田（営業）',
    );
  });

  it('管理者：「管理」メニューに4画面が並ぶ', async () => {
    stubSession(makeSession('admin'));
    renderApp('/');
    const nav = await screen.findByRole('navigation', { name: messages.nav.label });
    await userEvent.click(
      within(nav).getByRole('button', { name: new RegExp(messages.nav.admin) }),
    );
    for (const label of [
      messages.nav.csvImport,
      messages.nav.users,
      messages.nav.settings,
      messages.nav.notices,
    ]) {
      expect(await screen.findByRole('menuitem', { name: label })).toBeInTheDocument();
    }
  });

  it('コンテキストバーは SCR-05〜08 だけ。「自分のタスク」は aria-pressed で切り替わる', async () => {
    stubSession(makeSession('member'));
    const { router } = renderApp('/tasks');
    const toggle = await screen.findByRole('button', { name: messages.context.mine });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(toggle);
    expect(screen.getByRole('button', { name: messages.context.mine })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(router.state.location.search).toBe('?me=1');

    await router.navigate('/projects');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.projects.list.title }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: messages.context.mine })).not.toBeInTheDocument();
  });

  it('スキップリンクがある', async () => {
    stubSession(makeSession('member'));
    renderApp('/');
    expect(await screen.findByRole('link', { name: messages.skipToMain })).toHaveAttribute(
      'href',
      '#main',
    );
  });
});

describe('アプリの枠組み（スマートフォン）', () => {
  it('下部タブ（ダッシュ・一覧・かんばん・ガント・その他）を出し、上部の横ナビは出さない', async () => {
    setPhone(true);
    stubSession(makeSession('admin'));
    renderApp('/kanban');
    const tabs = await screen.findByRole('navigation', { name: messages.nav.label });
    expect(within(tabs).getByRole('link', { name: messages.nav.tabKanban })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(tabs).getByRole('button', { name: messages.nav.tabMore })).toBeInTheDocument();
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
  });

  it('管理者でも管理画面は「PC で操作してください」', async () => {
    setPhone(true);
    stubSession(makeSession('admin'));
    renderApp('/admin/users');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.pcOnly.title }),
    ).toBeInTheDocument();
  });

  it('SCR-12 は管理者ならスマートフォンでも開ける', async () => {
    setPhone(true);
    stubSession(makeSession('admin'));
    renderApp('/projects/3f6c1e0a-5b7d-4c2e-9a41-0d8b6e2f7a10/history');
    // PC 専用の案内は出ない（プロジェクトの取得は未登録の応答で 404 になり、SCR-E の「見つかりません」）
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeInTheDocument();
    expect(screen.queryByText(messages.error.pcOnly.title)).not.toBeInTheDocument();
  });
});

describe('入口の制御', () => {
  it('未ログイン（401）は SCR-01 へ、開いていた URL を戻り先に持つ', async () => {
    stubSession(() => problemResponse(401, 'UNAUTHENTICATED'));
    const { router } = renderApp('/tasks?me=1');
    expect(await screen.findByRole('heading', { level: 1, name: 'ログイン' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(new URLSearchParams(router.state.location.search).get('returnTo')).toBe('/tasks?me=1');
  });

  it('初回パスワード変更が必要なら SCR-04 へ移し、ナビゲーションは出さず「ログアウト」だけ', async () => {
    stubSession(makeSession('member', 'password_change_required'));
    const { router } = renderApp('/tasks');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.auth.password.titleInitial }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/password');
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.user.logout })).toBeInTheDocument();
  });

  it('管理者の第二要素の確認前は SCR-02、登録前は SCR-03', async () => {
    stubSession(makeSession('admin', 'mfa_verification_required'));
    const first = renderApp('/');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.auth.mfaVerify.title }),
    ).toBeInTheDocument();
    first.unmount();

    stubSession(makeSession('admin', 'mfa_enrollment_required'));
    renderApp('/kanban');
    expect(
      await screen.findByRole('heading', { level: 1, name: '多要素認証の登録' }),
    ).toBeInTheDocument();
  });

  it('担当者が管理画面の URL を開くと SCR-E「権限なし」', async () => {
    stubSession(makeSession('member'));
    renderApp('/admin/settings');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
  });

  it('存在しない URL は SCR-E「見つかりません」', async () => {
    stubSession(makeSession('member'));
    renderApp('/no-such-page');
    expect(
      await screen.findByRole('heading', { level: 1, name: '見つかりません' }),
    ).toBeInTheDocument();
  });

  it('保守中（503）は SCR-E「保守中」', async () => {
    stubSession(() => problemResponse(503, 'MAINTENANCE', {}, { 'Retry-After': '60' }));
    renderApp('/');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.maintenance.title }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.error.reconnect })).toBeInTheDocument();
  });

  it('想定外（500）は要求 ID を示す', async () => {
    stubSession(() => problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rid-500' }));
    renderApp('/');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.server.title }),
    ).toBeInTheDocument();
    expect(screen.getByText('rid-500')).toBeInTheDocument();
  });

  it('読み込み中は status を出す', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    renderApp('/');
    expect(screen.getByRole('status', { name: messages.loading })).toBeInTheDocument();
  });

  it('ログアウトで POST /auth/logout を呼びログイン画面へ戻る', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/auth/logout')) {
        expect(init?.method).toBe('POST');
        expect((init?.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf-token-1');
        return new Response(null, { status: 204 });
      }
      return jsonResponse(makeSession('member'));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { router } = renderApp('/');
    await userEvent.click(
      await screen.findByRole('button', { name: new RegExp(messages.user.menu) }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: messages.user.logout }));
    expect(await screen.findByRole('heading', { level: 1, name: 'ログイン' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });
});
