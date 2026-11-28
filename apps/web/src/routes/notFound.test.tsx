import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import { makeSession, problemResponse, renderApp, setPhone, stubApi } from '../test/helpers';

beforeEach(() => setPhone(false));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setPhone(false);
});

describe('存在しない URL（設計 16章-17・7.17。RVF-006）', () => {
  it('ログイン済み：シェルの中の「見つかりません」と左寄せのフッターが出る', async () => {
    stubApi({
      'GET /auth/session': () => makeSession('member'),
      'GET /notices/active': () => ({ items: [] }),
    });
    renderApp('/no-such-page');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).toBeInTheDocument();
    const footer = await screen.findByRole('contentinfo', { name: messages.footer.label });
    expect(screen.getAllByRole('contentinfo')).toHaveLength(1);
    expect(footer).not.toHaveClass('app-footer-center');
  });

  it('未ログイン：「見つかりません」は出さず、/login?returnTo=… へ移る', async () => {
    stubApi({
      'GET /auth/session': () => problemResponse(401, 'UNAUTHENTICATED'),
      'GET /notices/active': () => ({ items: [] }),
    });
    const { router } = renderApp('/no-such-page');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?returnTo=%2Fno-such-page');
    expect(
      screen.queryByRole('heading', { level: 1, name: messages.error.notFound.title }),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['第二要素の確認の途中', 'admin', 'mfa_verification_required', '/login/mfa'],
    ['パスワード変更の途中', 'member', 'password_change_required', '/password'],
  ] as const)(
    '制限状態（%s）：「見つかりません」は出さず、その状態の画面（%s）へ移す',
    async (_label, role, state, path) => {
      stubApi({
        'GET /auth/session': () => makeSession(role, state),
        'GET /notices/active': () => ({ items: [] }),
      });
      const { router } = renderApp('/no-such-page');
      await waitFor(() => expect(router.state.location.pathname).toBe(path));
      expect(
        screen.queryByRole('heading', { level: 1, name: messages.error.notFound.title }),
      ).not.toBeInTheDocument();
    },
  );
});
