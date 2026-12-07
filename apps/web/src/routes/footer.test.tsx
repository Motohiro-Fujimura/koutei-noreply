import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../api/queryClient';
import { AppProviders } from '../providers';
import { messages } from '../messages';
import { makeSession, problemResponse, renderApp, setPhone, stubApi } from '../test/helpers';
import { RouteError } from './RouteError';

const f = messages.footer;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

beforeEach(() => setPhone(false));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setPhone(false);
});

/** 画面に contentinfo が 1 つだけあり、2 つのリンクが入っている */
async function expectFooter(center: boolean) {
  const footer = await screen.findByRole('contentinfo', { name: f.label });
  expect(screen.getAllByRole('contentinfo')).toHaveLength(1);
  const links = within(footer).getAllByRole('link');
  expect(links).toHaveLength(2);
  expect(links[0]).toHaveAttribute('href', '/purpose.txt');
  expect(links[1]).toHaveAttribute('href', '/third-party-notices.txt');
  for (const a of links) {
    expect(a).toHaveAttribute('target', '_blank');
    expect(a).toHaveAttribute('rel', expect.stringContaining('noopener'));
    // jest-dom 8 の型は toHaveAccessibleName に expect.stringContaining（any）を渡せないので、正規表現で部分一致を確かめる
    expect(a).toHaveAccessibleName(new RegExp(escapeRegExp(f.newTabNote)));
  }
  if (center) expect(footer).toHaveClass('app-footer-center');
  else expect(footer).not.toHaveClass('app-footer-center');
  return footer;
}

describe('共通のフッター（設計 5.1.1。RV7-025）：各レイアウト', () => {
  it('SCR-01（PublicLayout）：ログイン前にも出る。中央寄せ。画面内の利用目的の文は残る', async () => {
    stubApi({ 'GET /notices/active': () => ({ items: [] }) });
    renderApp('/login');
    await screen.findByRole('heading', { level: 1, name: 'ログイン' });
    await expectFooter(true);
    expect(screen.getByText(messages.auth.login.purpose)).toBeInTheDocument();
  });

  it.each([
    ['SCR-02', '/login/mfa', 'mfa_verification_required'],
    ['SCR-03', '/mfa/enroll', 'mfa_enrollment_required'],
    ['SCR-04（初回）', '/password', 'password_change_required'],
  ] as const)(
    '%s（制限状態の minimal）：中央寄せで、下部タブの下余白はない',
    async (_name, path, state) => {
      setPhone(true);
      stubApi({
        'GET /auth/session': () => makeSession('admin', state),
        'GET /notices/active': () => ({ items: [] }),
      });
      renderApp(path);
      const footer = await expectFooter(true);
      expect(footer).not.toHaveClass('app-footer-tabbar');
    },
  );

  it('SCR-04（任意の変更。ログイン後）：左寄せ', async () => {
    stubApi({
      'GET /auth/session': () => makeSession('member'),
      'GET /notices/active': () => ({ items: [] }),
    });
    renderApp('/password');
    await expectFooter(false);
  });

  it('SCR-05：通常のシェルで左寄せ', async () => {
    stubApi({
      'GET /auth/session': () => makeSession('member'),
      'GET /notices/active': () => ({ items: [] }),
    });
    renderApp('/');
    await expectFooter(false);
  });

  it('シェルのない SCR-E（セッションの取得失敗）：中央寄せ', async () => {
    stubApi({
      'GET /auth/session': () => problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rid-1' }),
      'GET /notices/active': () => ({ items: [] }),
    });
    renderApp('/');
    await screen.findByRole('heading', { level: 1, name: messages.error.server.title });
    await expectFooter(true);
  });

  it('シェルのない SCR-E（RouteError：描画・読み込みの失敗）：中央寄せ', async () => {
    const router = createMemoryRouter([
      {
        path: '/',
        loader: () => {
          throw new Error('boom');
        },
        element: null,
        errorElement: <RouteError />,
      },
    ]);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stubApi({ 'GET /notices/active': () => ({ items: [] }) });
    render(
      <AppProviders client={createQueryClient()} testEnv>
        <RouterProvider router={router} />
      </AppProviders>,
    );
    await expectFooter(true);
  });
});
