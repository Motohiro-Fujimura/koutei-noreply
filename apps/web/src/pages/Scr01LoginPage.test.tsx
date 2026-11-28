import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import {
  jsonResponse,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  enter,
} from '../test/helpers';

const m = messages.auth.login;

beforeEach(() => setPhone(false));
afterEach(() => {
  vi.unstubAllGlobals();
});

async function fillAndSubmit(loginId = 'taro', password = 'Password-1234') {
  const user = userEvent.setup();
  if (loginId) await enter(user, await screen.findByLabelText('ログインID（必須）'), loginId);
  if (password) await enter(user, screen.getByLabelText('パスワード（必須）'), password);
  await user.click(screen.getByRole('button', { name: m.submit }));
  return user;
}

describe('SCR-01 ログイン', () => {
  it('フォーム・利用目的を出し、新規登録・再設定のリンクは作らない（リンクは共通のフッターの 2 つだけ）', async () => {
    stubApi({});
    renderApp('/login');
    expect(await screen.findByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
    expect(screen.getByLabelText('ログインID（必須）')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('パスワード（必須）')).toHaveAttribute(
      'autocomplete',
      'current-password',
    );
    expect(screen.getByText(m.purpose)).toBeInTheDocument();
    expect(screen.getByText(m.forgot)).toBeInTheDocument();
    // 本文にリンクはなく、あるのは共通のフッター（設計 5.1.1）の 2 つだけ
    const footer = screen.getByRole('contentinfo', { name: messages.footer.label });
    expect(screen.getAllByRole('link')).toHaveLength(2);
    expect(within(footer).getAllByRole('link')).toHaveLength(2);
  });

  it('［表示］でパスワードの文字を見られる', async () => {
    stubApi({});
    renderApp('/login');
    const user = userEvent.setup();
    const input = await screen.findByLabelText('パスワード（必須）');
    expect(input).toHaveAttribute('type', 'password');
    const toggle = screen.getByRole('button', { name: 'パスワードを表示する' });
    await user.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  it('空のまま送ると、まとめと項目ごとの誤りを出し、最初の誤りへ焦点を移す（送信しない）', async () => {
    const api = stubApi({});
    renderApp('/login');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: m.submit }));
    expect(await screen.findByText(messages.auth.form.summary(2))).toBeInTheDocument();
    const id = screen.getByLabelText('ログインID（必須）');
    expect(id).toHaveAttribute('aria-invalid', 'true');
    expect(id).toHaveAccessibleDescription(new RegExp(m.loginIdRequired));
    await waitFor(() => expect(id).toHaveFocus());
    expect(screen.getByLabelText('パスワード（必須）')).toHaveAttribute('aria-invalid', 'true');
    expect(api.calls('POST', '/auth/login')).toHaveLength(0);
  });

  it('成功：戻り先（検証済み）へ移る。ID は小文字にする前の値の前後空白だけ除いて送る', async () => {
    const api = stubApi({ 'POST /auth/login': () => makeSession('member') });
    const { router } = renderApp('/login?returnTo=%2Ftasks%3Fmine%3D1');
    await fillAndSubmit(' taro ');
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
    expect(router.state.location.search).toBe('?mine=1');
    expect(api.calls('POST', '/auth/login')[0]?.body).toEqual({
      loginId: 'taro',
      password: 'Password-1234',
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: 'タスク一覧' }),
    ).toBeInTheDocument();
  });

  it.each(['//evil.example', 'https://evil.example', '/\\evil.example'])(
    '外部への戻り先（%s）は使わず、ダッシュボードへ（SEC-016）',
    async (bad) => {
      stubApi({ 'POST /auth/login': () => makeSession('member') });
      const { router } = renderApp(`/login?returnTo=${encodeURIComponent(bad)}`);
      await fillAndSubmit();
      await waitFor(() => expect(router.state.location.pathname).toBe('/'));
      expect(router.state.location.search).toBe('');
    },
  );

  it.each([
    ['mfa_verification_required', '/login/mfa'],
    ['password_change_required', '/password'],
    ['mfa_enrollment_required', '/mfa/enroll'],
  ] as const)('state=%s のときは %s へ', async (state, path) => {
    stubApi({ 'POST /auth/login': () => makeSession('admin', state) });
    const { router } = renderApp('/login');
    await fillAndSubmit();
    await waitFor(() => expect(router.state.location.pathname).toBe(path));
  });

  it('第二要素の確認へ進むときも、戻り先を引き継ぐ', async () => {
    stubApi({ 'POST /auth/login': () => makeSession('admin', 'mfa_verification_required') });
    const { router } = renderApp('/login?returnTo=%2Fkanban');
    await fillAndSubmit();
    await waitFor(() => expect(router.state.location.pathname).toBe('/login/mfa'));
    expect(router.state.location.search).toBe('?returnTo=%2Fkanban');
  });

  it('送信中は［ログインしています…］で二重に送れない', async () => {
    let release: (r: Response) => void = () => undefined;
    const api = stubApi({
      'POST /auth/login': () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });
    renderApp('/login');
    const user = await fillAndSubmit();
    const busy = await screen.findByRole('button', { name: m.submitting });
    expect(busy).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(api.calls('POST', '/auth/login')).toHaveLength(1);
    release(jsonResponse(makeSession('member')));
  });

  it('失敗：文言を上部に出し、パスワードを空にして ID は残し、パスワード欄へ焦点', async () => {
    stubApi({ 'POST /auth/login': () => problemResponse(401, 'LOGIN_FAILED') });
    renderApp('/login');
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(m.failed);
    expect(screen.getByLabelText('ログインID（必須）')).toHaveValue('taro');
    const pw = screen.getByLabelText('パスワード（必須）');
    expect(pw).toHaveValue('');
    await waitFor(() => expect(pw).toHaveFocus());
  });

  it.each([
    ['ACCOUNT_LOCKED', m.locked],
    ['INITIAL_PASSWORD_EXPIRED', m.initialExpired],
  ])('%s の文言', async (code, text) => {
    stubApi({ 'POST /auth/login': () => problemResponse(401, code) });
    renderApp('/login');
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
  });

  it('429：試行が多すぎる文言（フォーム上部）', async () => {
    stubApi({
      'POST /auth/login': () => problemResponse(429, 'RATE_LIMITED', {}, { 'Retry-After': '60' }),
    });
    renderApp('/login');
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.error.rateLimited);
  });

  it('500：要求 ID だけを示し、サーバーの詳細は出さない', async () => {
    stubApi({
      'POST /auth/login': () =>
        problemResponse(500, 'INTERNAL_ERROR', {
          detail: 'SELECT * FROM users',
          requestId: 'req-123',
        }),
    });
    renderApp('/login');
    await fillAndSubmit();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('req-123');
    expect(alert).not.toHaveTextContent('SELECT');
  });

  it('通信できないとき：入力は残り、通信の文言を出す', async () => {
    const api = stubApi({});
    api.fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/auth/session')) return problemResponse(401, 'UNAUTHENTICATED');
      throw new TypeError('network');
    });
    renderApp('/login');
    await fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.error.network.body);
    expect(screen.getByLabelText('ログインID（必須）')).toHaveValue('taro');
  });

  it('ログアウト後に戻ると「ログアウトしました。」を出す', async () => {
    stubApi({});
    renderApp({ pathname: '/login', state: { notice: 'loggedOut' } });
    expect(await screen.findByRole('status')).toHaveTextContent(messages.auth.notice.loggedOut);
  });

  it.each([
    ['idle', messages.auth.notice.idle],
    ['expired', messages.auth.notice.expired],
    ['timeout', messages.auth.notice.timeout],
  ] as const)('失効して戻ると（%s）の案内を出す', async (notice, text) => {
    stubApi({});
    renderApp({ pathname: '/login', state: { notice } });
    expect(await screen.findByRole('status')).toHaveTextContent(text);
  });

  it('ログイン済みで開くとダッシュボードへ移す', async () => {
    stubApi({ 'GET /auth/session': () => makeSession('member') });
    const { router } = renderApp('/login');
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'ダッシュボード' }),
    ).toBeInTheDocument();
  });

  it('未ログインでログインが必要な URL を開くと、戻り先つきで SCR-01 へ（案内は出さない）', async () => {
    stubApi({});
    const { router } = renderApp('/tasks?mine=1');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?returnTo=%2Ftasks%3Fmine%3D1');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
