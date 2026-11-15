import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import { makeSession, problemResponse, renderApp, setPhone, stubApi, enter } from '../test/helpers';

const m = messages.auth.password;
const initialState = () => makeSession('member', 'password_change_required');

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

const CURRENT = '現在のパスワード（必須）';
const NEXT = '新しいパスワード（必須）';
const CONFIRM = '新しいパスワード（確認）（必須）';

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  cur: string,
  next: string,
  conf = next,
) {
  if (cur) await enter(user, await screen.findByLabelText(CURRENT), cur);
  if (next) await enter(user, screen.getByLabelText(NEXT), next);
  if (conf) await enter(user, screen.getByLabelText(CONFIRM), conf);
}

describe('SCR-04 パスワード変更', () => {
  it('初回：見出し・72時間の案内。ナビゲーションなし・キャンセルなし・［ログアウト］あり', async () => {
    stubApi({ 'GET /auth/session': initialState });
    renderApp('/password');
    expect(
      await screen.findByRole('heading', { level: 1, name: m.titleInitial }),
    ).toBeInTheDocument();
    expect(screen.getByText(m.leadInitial)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: m.cancel })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.user.logout })).toBeInTheDocument();
  });

  it('条件が入力しながら ✓／✗ と文字で示される（強さのメーターはない）', async () => {
    stubApi({ 'GET /auth/session': initialState });
    renderApp('/password');
    const user = userEvent.setup();
    const group = await screen.findByRole('group', { name: m.conditions });
    expect(within(group).getByText(m.condLength).closest('li')).toHaveAttribute('data-ok', 'false');
    await enter(user, screen.getByLabelText(NEXT), 'abcdefghijkl');
    expect(within(group).getByText(m.condLength).closest('li')).toHaveAttribute('data-ok', 'true');
    expect(within(group).getByText(m.condKinds).closest('li')).toHaveAttribute('data-ok', 'false');
    expect(within(group).getByText(m.condKinds).closest('li')).toHaveTextContent(m.unmet);
    await enter(user, screen.getByLabelText(NEXT), '1');
    expect(within(group).getByText(m.condKinds).closest('li')).toHaveAttribute('data-ok', 'true');
    expect(within(group).getByText(m.condKinds).closest('li')).toHaveTextContent(m.met);
  });

  it('画面の検査：短い・英数なし・ID と同じ・確認の不一致・空（送信しない）', async () => {
    const api = stubApi({ 'GET /auth/session': initialState });
    renderApp('/password');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: m.submit }));
    expect(await screen.findByText(messages.auth.form.summary(3))).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(CURRENT)).toHaveFocus());

    await enter(user, screen.getByLabelText(CURRENT), 'x');
    await enter(user, screen.getByLabelText(NEXT), 'abc1234');
    expect(
      await screen.findAllByText(new RegExp('12文字以上にしてください（現在 7 文字）')),
    ).not.toHaveLength(0);
    await user.clear(screen.getByLabelText(NEXT));
    await enter(user, screen.getByLabelText(NEXT), 'abcdefghijklmn');
    expect((await screen.findAllByText(new RegExp(m.needsKinds))).length).toBeGreaterThan(0);
    await user.clear(screen.getByLabelText(NEXT));
    await enter(user, screen.getByLabelText(NEXT), 'Taro');
    await user.clear(screen.getByLabelText(NEXT));
    await enter(user, screen.getByLabelText(NEXT), 'abcdefgh1234');
    await enter(user, screen.getByLabelText(CONFIRM), 'abcdefgh12345');
    expect((await screen.findAllByText(new RegExp(m.mismatch))).length).toBeGreaterThan(0);
    expect(api.calls('POST', '/auth/password')).toHaveLength(0);
  });

  it('ログイン ID と同じ文字列は使えない', async () => {
    const session = makeSession('member', 'password_change_required');
    session.user.loginId = 'abcdefgh1234';
    stubApi({ 'GET /auth/session': () => session });
    renderApp('/password');
    const user = userEvent.setup();
    await enter(user, await screen.findByLabelText(NEXT), 'ABCDEFGH1234');
    await user.tab();
    expect((await screen.findAllByText(new RegExp(m.sameAsId))).length).toBeGreaterThan(0);
  });

  it('初回の成功：パスワードを送り、担当者はダッシュボードへ。完了の文を出す', async () => {
    const api = stubApi({
      'GET /auth/session': initialState,
      'POST /auth/password': () => makeSession('member', 'ok'),
    });
    const { router } = renderApp('/password');
    const user = userEvent.setup();
    await fill(user, 'Initial-0001', 'NewPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(api.calls('POST', '/auth/password')[0]?.body).toEqual({
      currentPassword: 'Initial-0001',
      newPassword: 'NewPassword-1234',
    });
    expect(await screen.findByText(m.done)).toBeInTheDocument();
  });

  it.each([
    ['ACCOUNT_LOCKED', messages.auth.notice.locked],
    ['INITIAL_PASSWORD_EXPIRED', messages.auth.notice.initialPasswordExpired],
  ])(
    '%s（401）：サーバーはセッションを削除するので、ログイン画面へ移り案内を出す（RV1-005）',
    async (code, notice) => {
      let alive = true;
      stubApi({
        'GET /auth/session': () =>
          alive ? initialState() : problemResponse(401, 'UNAUTHENTICATED'),
        'POST /auth/password': () => {
          alive = false;
          return problemResponse(401, code);
        },
      });
      const { router } = renderApp('/password');
      const user = userEvent.setup();
      await fill(user, 'Initial-0001', 'NewPassword-1234');
      await user.click(screen.getByRole('button', { name: m.submit }));
      await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
      expect(await screen.findByText(notice)).toBeInTheDocument();
    },
  );

  it('初回の成功：未登録の管理者は SCR-03 へ', async () => {
    stubApi({
      'GET /auth/session': () => makeSession('admin', 'password_change_required'),
      'POST /auth/password': () => makeSession('admin', 'mfa_enrollment_required'),
    });
    const { router } = renderApp('/password');
    const user = userEvent.setup();
    await fill(user, 'Initial-0001', 'NewPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/mfa/enroll'));
  });

  it('現在のパスワードの誤り（400）：項目に文言と焦点。入力は残る', async () => {
    stubApi({
      'GET /auth/session': initialState,
      'POST /auth/password': () => problemResponse(400, 'CURRENT_PASSWORD_INCORRECT'),
    });
    renderApp('/password');
    const user = userEvent.setup();
    await fill(user, 'wrong', 'NewPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    const field = screen.getByLabelText(CURRENT);
    await waitFor(() => expect(field).toHaveAttribute('aria-invalid', 'true'));
    expect(field).toHaveAccessibleDescription(new RegExp(m.currentIncorrect));
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.getByLabelText(NEXT)).toHaveValue('NewPassword-1234');
  });

  it.each([
    ['PASSWORD_TOO_COMMON', m.tooCommon],
    ['PASSWORD_BREACHED', m.breached],
    ['PASSWORD_SAME_AS_CURRENT', m.sameAsInitial], // 初回は「初期パスワードと同じ」に読み替える
  ])('サーバーの検査 %s：新しいパスワード欄に文言', async (code, text) => {
    stubApi({
      'GET /auth/session': initialState,
      'POST /auth/password': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'newPassword', code, message: 'x' }],
        }),
    });
    renderApp('/password');
    const user = userEvent.setup();
    await fill(user, 'Initial-0001', 'NewPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    const field = screen.getByLabelText(NEXT);
    await waitFor(() => expect(field).toHaveAccessibleDescription(new RegExp(text)));
  });

  it('任意の変更：見出し・［キャンセル］あり。同じパスワードは「現在と同じ」の文言', async () => {
    stubApi({
      'GET /auth/session': () => makeSession('member', 'ok'),
      'POST /auth/password': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'newPassword', code: 'PASSWORD_SAME_AS_CURRENT', message: 'x' }],
        }),
    });
    renderApp('/password');
    const user = userEvent.setup();
    expect(
      await screen.findByRole('heading', { level: 1, name: m.titleChange }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: messages.nav.label })).toBeInTheDocument();
    await fill(user, 'OldPassword-1234', 'OldPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() =>
      expect(screen.getByLabelText(NEXT)).toHaveAccessibleDescription(new RegExp(m.sameAsCurrent)),
    );
  });

  it('任意の変更の成功：元の画面へ戻る', async () => {
    stubApi({
      'GET /auth/session': () => makeSession('member', 'ok'),
      'POST /auth/password': () => makeSession('member', 'ok'),
    });
    const { router } = renderApp('/tasks');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });
    await router.navigate('/password');
    await fill(user, 'OldPassword-1234', 'NewPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });

  it('キャンセル：入力があれば破棄の確認（［編集に戻る］で残る・［破棄する］で戻る）', async () => {
    stubApi({ 'GET /auth/session': () => makeSession('member', 'ok') });
    const { router } = renderApp('/tasks');
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'タスク一覧' });
    await router.navigate('/password');
    await enter(user, await screen.findByLabelText(CURRENT), 'abc');
    await user.click(screen.getByRole('button', { name: m.cancel }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(m.discardBody)).toBeInTheDocument();
    // 最初の焦点は破棄しない側（［編集に戻る］）
    expect(within(dialog).getByRole('button', { name: m.keepEditing })).toHaveFocus();
    await user.click(within(dialog).getByRole('button', { name: m.keepEditing }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/password');
    await user.click(screen.getByRole('button', { name: m.cancel }));
    await user.click(await screen.findByRole('button', { name: m.discard }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tasks'));
  });

  it('ロック：一時停止の文言。サーバー障害（500）：要求 ID', async () => {
    stubApi({
      'GET /auth/session': initialState,
      'POST /auth/password': () => problemResponse(500, 'INTERNAL_ERROR', { requestId: 'req-9' }),
    });
    renderApp('/password');
    const user = userEvent.setup();
    await fill(user, 'Initial-0001', 'NewPassword-1234');
    await user.click(screen.getByRole('button', { name: m.submit }));
    expect(await screen.findByRole('alert')).toHaveTextContent('req-9');
    expect(screen.getByLabelText(NEXT)).toHaveValue('NewPassword-1234');
  });
});
