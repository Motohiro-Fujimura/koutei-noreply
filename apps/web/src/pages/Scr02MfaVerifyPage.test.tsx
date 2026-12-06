import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCsrfToken } from '../api/csrf';
import { messages } from '../messages';
import { makeSession, problemResponse, renderApp, setPhone, stubApi, enter } from '../test/helpers';

const m = messages.auth.mfaVerify;
const restricted = () => makeSession('admin', 'mfa_verification_required');

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('SCR-02 多要素認証の確認', () => {
  it('入口：制限状態のとき表示。ナビゲーションなしで「ログアウト」だけ。数字キーボード・one-time-code', async () => {
    stubApi({ 'GET /auth/session': restricted });
    renderApp('/login/mfa');
    expect(await screen.findByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.user.logout })).toBeInTheDocument();
    const input = screen.getByLabelText('確認コード（必須）');
    expect(input).toHaveAttribute('inputmode', 'numeric');
    expect(input).toHaveAttribute('autocomplete', 'one-time-code');
    expect(screen.getByText(m.help)).toBeInTheDocument();
  });

  it('未ログインなら SCR-01 へ', async () => {
    stubApi({});
    const { router } = renderApp('/login/mfa');
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('空・桁違いは項目の誤り（送信しない）。自動では送信しない', async () => {
    const api = stubApi({ 'GET /auth/session': restricted });
    renderApp('/login/mfa');
    const user = userEvent.setup();
    const input = await screen.findByLabelText('確認コード（必須）');
    await user.click(screen.getByRole('button', { name: m.submit }));
    expect((await screen.findAllByText(new RegExp(m.codeRequired))).length).toBeGreaterThan(0);
    await enter(user, input, '12345');
    expect((await screen.findAllByText(new RegExp(m.codeFormat))).length).toBeGreaterThan(0);
    await enter(user, input, '6'); // 6桁になっても自動では送らない
    expect(api.calls('POST', '/auth/mfa/verify')).toHaveLength(0);
  });

  it('成功：全角数字は半角に直して送り、通常の状態ならダッシュボード', async () => {
    const api = stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/verify': () => makeSession('admin', 'ok'),
    });
    const { router } = renderApp('/login/mfa');
    const user = userEvent.setup();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '１２３ ４５６');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(api.calls('POST', '/auth/mfa/verify')[0]?.body).toEqual({ code: '123456' });
  });

  it('成功：初期パスワードなら SCR-04 へ。戻り先があれば通常の状態でそこへ', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/verify': () => makeSession('admin', 'password_change_required'),
    });
    const { router } = renderApp('/login/mfa?returnTo=%2Fkanban');
    const user = userEvent.setup();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/password'));
  });

  it('成功：戻り先（検証済み）へ', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/verify': () => makeSession('admin', 'ok'),
    });
    const { router } = renderApp('/login/mfa?returnTo=%2Fkanban');
    const user = userEvent.setup();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/kanban'));
  });

  it('コードの誤り：項目に文言を出し、入力欄へ焦点', async () => {
    stubApi({
      'GET /auth/session': restricted,
      'POST /auth/mfa/verify': () => problemResponse(401, 'MFA_CODE_INVALID'),
    });
    renderApp('/login/mfa');
    const user = userEvent.setup();
    const input = await screen.findByLabelText('確認コード（必須）');
    await enter(user, input, '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    expect(await screen.findAllByText(new RegExp('確認コードが正しくありません'))).not.toHaveLength(
      0,
    );
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('ロック（5回失敗）：セッションは消えるので、ログイン画面へ移り15分の停止を案内する（RV1-005）', async () => {
    let alive = true;
    stubApi({
      'GET /auth/session': () => (alive ? restricted() : problemResponse(401, 'UNAUTHENTICATED')),
      'POST /auth/mfa/verify': () => {
        alive = false; // サーバーはセッションを削除する
        return problemResponse(401, 'ACCOUNT_LOCKED');
      },
    });
    const { router } = renderApp('/login/mfa');
    const user = userEvent.setup();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByText(messages.auth.notice.locked)).toBeInTheDocument();
    expect(getCsrfToken()).toBeNull();
  });

  it('15分たって 401：SCR-01 へ戻し「時間切れです」を出す', async () => {
    let expired = false;
    stubApi({
      'GET /auth/session': () => (expired ? problemResponse(401, 'UNAUTHENTICATED') : restricted()),
      'POST /auth/mfa/verify': () => {
        expired = true;
        return problemResponse(401, 'UNAUTHENTICATED');
      },
    });
    const { router } = renderApp('/login/mfa');
    const user = userEvent.setup();
    await enter(user, await screen.findByLabelText('確認コード（必須）'), '123456');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByRole('status')).toHaveTextContent(messages.auth.notice.timeout);
  });

  it('［ログインからやり直す］：ログアウトして SCR-01 へ', async () => {
    // サーバーはログアウトでセッションを削除する（以後の GET /auth/session は 401）。
    // 制限状態を返し続けると、SCR-01 がセッションを確かめて SCR-02 へ戻すため、/login は数十 ms しか続かず、
    // waitFor がその一瞬を捕まえられるかが実行の速さで変わる（BUG-014）
    let alive = true;
    const api = stubApi({
      'GET /auth/session': () => (alive ? restricted() : problemResponse(401, 'UNAUTHENTICATED')),
      'POST /auth/logout': () => {
        alive = false;
        return new Response(null, { status: 204 });
      },
    });
    const { router } = renderApp('/login/mfa');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: m.restart }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.auth.login.title }),
    ).toBeInTheDocument();
    expect(api.calls('POST', '/auth/logout')).toHaveLength(1);
    // SCR-01 のセッションの確認（401）が済んだあとも、SCR-01 に留まる
    await waitFor(() => expect(api.calls('GET', '/auth/session')).toHaveLength(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(router.state.location.pathname).toBe('/login');
  });
});
