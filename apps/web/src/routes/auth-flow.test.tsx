import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetActivity } from '../api/activity';
import { apiFetch } from '../api/client';
import { messages } from '../messages';
import { makeSession, problemResponse, renderApp, setPhone, stubApi } from '../test/helpers';

beforeEach(() => {
  setPhone(false);
  resetActivity();
});
afterEach(() => vi.unstubAllGlobals());

describe('認証まわりの画面の流れ（設計 4.2）', () => {
  it('操作中に制限状態の 403 を受けたら、セッションを取り直して該当の画面へ移す', async () => {
    let restricted = false;
    stubApi({
      'GET /auth/session': () =>
        restricted ? makeSession('admin', 'mfa_enrollment_required') : makeSession('admin'),
      'GET /users': () => {
        restricted = true; // 他の管理者に権限を変えられた、など
        return problemResponse(403, 'MFA_ENROLLMENT_REQUIRED');
      },
    });
    const { router } = renderApp('/admin/users');
    await waitFor(() => expect(router.state.location.pathname).toBe('/mfa/enroll'));
  });

  it('無操作の期限を過ぎたあとの 401：戻り先つきで SCR-01 へ、無操作の案内を出す', async () => {
    const past = makeSession('member');
    past.idleExpiresAt = '2026-11-15T09:00:00+09:00';
    let n = 0;
    stubApi({
      'GET /auth/session': () => (++n === 1 ? past : problemResponse(401, 'UNAUTHENTICATED')),
      'GET /users': () => problemResponse(401, 'UNAUTHENTICATED'),
    });
    const { router } = renderApp('/tasks');
    await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });
    resetActivity(); // 取得の直後は「操作」に数えられるため、操作のないまま期限を過ぎた状態にする
    // 何かの操作で 401 を受けたことにする
    await apiFetch('/users').catch(() => undefined);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?returnTo=%2Ftasks');
    // 画面の切り替わりの途中で、一覧の読み込み中の表示（role=status）がまだ残ることがあるため、案内の文で探す
    await waitFor(() =>
      expect(
        screen
          .getAllByRole('status')
          .some((e) => e.textContent?.includes(messages.auth.notice.idle)),
      ).toBe(true),
    );
  });

  it('期限内の 401（理由不明）：「ログインの有効期限が切れました」', async () => {
    const live = makeSession('member');
    live.idleExpiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    let n = 0;
    stubApi({
      'GET /auth/session': () => (++n === 1 ? live : problemResponse(401, 'UNAUTHENTICATED')),
      'GET /users': () => problemResponse(401, 'UNAUTHENTICATED'),
    });
    const { router } = renderApp('/tasks');
    await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });
    await apiFetch('/users').catch(() => undefined);
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByRole('status')).toHaveTextContent(messages.auth.notice.expired);
  });

  it('ログアウト：POST /auth/logout → SCR-01 に「ログアウトしました。」。戻っても内容は表示されない', async () => {
    let loggedOut = false;
    const api = stubApi({
      'GET /auth/session': () =>
        loggedOut ? problemResponse(401, 'UNAUTHENTICATED') : makeSession('member'),
      'POST /auth/logout': () => {
        loggedOut = true;
        return new Response(null, { status: 204 });
      },
    });
    const { router } = renderApp('/tasks');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: new RegExp(messages.user.menu) }));
    await user.click(await screen.findByRole('menuitem', { name: messages.user.logout }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByRole('status')).toHaveTextContent(messages.auth.notice.loggedOut);
    expect(api.calls('POST', '/auth/logout')).toHaveLength(1);
    expect(api.calls('POST', '/auth/logout')[0]?.headers.get('X-CSRF-Token')).toBe('csrf-token-1');
    // 戻ると、セッションを取り直して 401 → 再びログイン画面（データは出ない）
    await router.navigate('/tasks');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.queryByRole('heading', { name: 'タスク一覧' })).not.toBeInTheDocument();
  });

  it('制限状態では他の画面の URL を開いても入口の画面へ移る（ナビゲーションなし）', async () => {
    stubApi({ 'GET /auth/session': () => makeSession('member', 'password_change_required') });
    const { router } = renderApp('/tasks');
    await waitFor(() => expect(router.state.location.pathname).toBe('/password'));
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });
});
