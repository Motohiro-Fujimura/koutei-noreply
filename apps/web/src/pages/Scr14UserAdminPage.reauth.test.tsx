import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { User } from '../shared';
import {
  enter,
  jsonResponse,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

/**
 * SCR-14：再認証の境界の試験（RV1-011）、RV1-006・SEC-057 の画面側。
 * 基本の流れ（成功・やめる・コードの誤り）は Scr14UserAdminPage.test.tsx。
 */
const m = messages.users;
const reauthTitle = messages.auth.reauth.title;

function user(over: Partial<User> & Pick<User, 'id' | 'loginId' | 'displayName'>): User {
  return {
    role: 'member',
    isActive: true,
    mustChangePassword: false,
    initialPasswordExpiresAt: null,
    mfaEnrolled: false,
    mfaEnrollCodeExpiresAt: null,
    anonymizedAt: null,
    createdAt: '2026-11-01T10:00:00+09:00',
    updatedAt: '2026-11-01T10:00:00+09:00',
    version: 3,
    ...over,
  };
}

function fixtures(): User[] {
  return [
    user({
      id: 'u1',
      loginId: 'taro',
      displayName: '山田（営業）',
      role: 'admin',
      mfaEnrolled: true,
    }),
    user({ id: 'u2', loginId: 'user02', displayName: '担当者B' }),
    user({ id: 'u4', loginId: 'user04', displayName: '退職者D', role: 'viewer', isActive: false }),
    user({ id: 'u5', loginId: 'admin2', displayName: '管理者E', role: 'admin', mfaEnrolled: true }),
  ];
}

function setup(routes: Record<string, ApiHandler> = {}) {
  const api = stubApi({
    'GET /auth/session': () => makeSession('admin'),
    'GET /users': () => ({ items: fixtures() }),
    ...routes,
  });
  const utils = renderApp('/admin/users');
  return { api, ...utils, user: userEvent.setup() };
}

type U = ReturnType<typeof userEvent.setup>;

async function openMenu(u: U, displayName: string) {
  await u.click(await screen.findByRole('button', { name: m.menu(displayName) }));
}

async function passReauth(u: U, code = '123456') {
  const reauth = await screen.findByRole('alertdialog', { name: reauthTitle });
  await enter(u, within(reauth).getByLabelText('確認コード（必須）'), code);
  await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.submit }));
  return reauth;
}

/** 1回目だけ REAUTH_REQUIRED を返し、2回目は second の結果を返す */
function reauthOnce(second: () => Response | object): ApiHandler {
  let first = true;
  return () => {
    if (first) {
      first = false;
      return problemResponse(403, 'REAUTH_REQUIRED');
    }
    return second();
  };
}

const reauthOk: ApiHandler = () => ({ reauthExpiresAt: '2026-11-15T10:05:00+09:00' });

async function fillCreate(u: U, role: string) {
  await u.click(await screen.findByRole('button', { name: m.create }));
  const dialog = await screen.findByRole('dialog', { name: m.dialog.createTitle });
  await enter(u, within(dialog).getByLabelText('ログインID（必須）'), 'NewUser01');
  await enter(u, within(dialog).getByLabelText('表示名（必須）'), '新人Ｆ');
  await u.selectOptions(within(dialog).getByLabelText('権限（必須）'), role);
  await enter(u, within(dialog).getByLabelText('初期パスワード（必須）'), 'Initial-Pass-1');
  return dialog;
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('SCR-14 再認証の境界（RV1-011）', { timeout: 60_000 }, () => {
  it('(a) 送り直しでも REAUTH_REQUIRED：2回目のダイアログは出さず、操作は2回までで、エラーを示す', async () => {
    const { api, user: u } = setup({
      'POST /users': () => problemResponse(403, 'REAUTH_REQUIRED'),
      'POST /auth/reauth': reauthOk,
    });
    const dialog = await fillCreate(u, 'admin');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
    await passReauth(u);
    await waitFor(() => expect(api.calls('POST', '/users')).toHaveLength(2));
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
    );
    await within(dialog).findByRole('alert');
    expect(api.calls('POST', '/auth/reauth')).toHaveLength(1);
    expect(api.calls('POST', '/users')).toHaveLength(2); // ループしない
  });

  it('(b) 再認証で ACCOUNT_LOCKED：セッションが消えていればログイン画面へ移り、案内を出す（RV1-005）', async () => {
    let alive = true;
    const { router, user: u } = setup({
      'GET /auth/session': () =>
        alive ? makeSession('admin') : problemResponse(401, 'UNAUTHENTICATED'),
      'POST /users/u5/mfa-reset': () => problemResponse(403, 'REAUTH_REQUIRED'),
      'POST /auth/reauth': () => {
        alive = false; // サーバーはセッションを削除する
        return problemResponse(401, 'ACCOUNT_LOCKED', { retryAfterSeconds: 900 });
      },
    });
    await openMenu(u, '管理者E');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.resetMfa) }));
    await u.click(await screen.findByRole('button', { name: m.confirm.resetMfaRun }));
    await passReauth(u);
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.auth.login.title }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
    expect(await screen.findByText(messages.auth.notice.locked)).toBeInTheDocument();
  });

  it('(c) 権限の変更（PATCH、担当者→管理者）：確認 → 再認証 → 同じ内容で1回だけ送り直し', async () => {
    const updated = {
      ...user({ id: 'u2', loginId: 'user02', displayName: '担当者B', role: 'admin' }),
      enrollmentCode: 'ABCDEFGHJKLMNPQR',
    };
    const { api, user: u } = setup({
      'PATCH /users/u2': reauthOnce(() => updated),
      'POST /auth/reauth': reauthOk,
    });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    await u.selectOptions(within(dialog).getByLabelText('権限（必須）'), 'admin');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitEdit }));
    await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
    await passReauth(u);
    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(within(result).getByTestId('result-code')).toHaveTextContent('ABCD-EFGH-JKLM-NPQR');
    const patches = api.calls('PATCH', '/users/u2');
    expect(patches).toHaveLength(2);
    expect(patches[1]?.body).toEqual(patches[0]?.body);
    expect(patches[0]?.body).toEqual({ version: 3, role: 'admin' });
  });

  it('(c) パスワードの再設定：再認証 → 同じ内容で1回だけ送り直し → 新しい初期パスワード', async () => {
    const updated = user({ id: 'u2', loginId: 'user02', displayName: '担当者B' });
    const { api, user: u } = setup({
      'POST /users/u2/password-reset': reauthOnce(() => updated),
      'POST /auth/reauth': reauthOk,
    });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.resetPassword) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.resetTitle });
    await enter(u, within(dialog).getByLabelText('初期パスワード（必須）'), 'Reset-Pass-2026');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitReset }));
    await passReauth(u);
    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(within(result).getByTestId('result-password')).toHaveTextContent('Reset-Pass-2026');
    const posts = api.calls('POST', '/users/u2/password-reset');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual(posts[0]?.body);
  });

  it('(c) 匿名化：確認 → 再認証 → 同じ内容で1回だけ送り直し', async () => {
    const { api, user: u } = setup({
      'POST /users/u4/anonymize': reauthOnce(() =>
        user({ id: 'u4', loginId: 'anon-0001', displayName: '匿名化済み-0001', isActive: false }),
      ),
      'POST /auth/reauth': reauthOk,
    });
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await openMenu(u, '退職者D');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.anonymize) }));
    const confirm = await screen.findByRole('alertdialog', {
      name: m.confirm.anonymizeTitle('退職者D'),
    });
    await enter(u, within(confirm).getByLabelText(m.confirm.anonymizeInput), 'user04');
    await u.click(within(confirm).getByRole('button', { name: m.confirm.anonymizeRun }));
    await passReauth(u);
    expect(await screen.findByText(m.result.anonymized)).toBeInTheDocument();
    expect(api.calls('POST', '/users/u4/anonymize')).toHaveLength(2);
  });

  it('(d) 再認証のあとの送り直しが 409 VERSION_CONFLICT：競合の文言を出し、一覧を取り直す', async () => {
    let list = 0;
    const { api, user: u } = setup({
      'GET /users': () => {
        list += 1;
        return { items: fixtures() };
      },
      'POST /users/u5/mfa-reset': reauthOnce(() => problemResponse(409, 'VERSION_CONFLICT')),
      'POST /auth/reauth': reauthOk,
    });
    await openMenu(u, '管理者E');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.resetMfa) }));
    await u.click(await screen.findByRole('button', { name: m.confirm.resetMfaRun }));
    await passReauth(u);
    expect(await screen.findByText(m.dialog.conflict)).toBeInTheDocument();
    expect(api.calls('POST', '/users/u5/mfa-reset')).toHaveLength(2);
    await waitFor(() => expect(list).toBeGreaterThanOrEqual(2));
  });
});

describe('SCR-14 管理者の無効化・再有効化の再認証（SEC-056 案B）', { timeout: 60_000 }, () => {
  it('無効化（対象が管理者）：REAUTH_REQUIRED → 再認証 → 同じ内容で1回だけ送り直し', async () => {
    const { api, user: u } = setup({
      'POST /users/u5/deactivate': reauthOnce(() =>
        user({
          id: 'u5',
          loginId: 'admin2',
          displayName: '管理者E',
          role: 'admin',
          isActive: false,
        }),
      ),
      'POST /auth/reauth': reauthOk,
    });
    await openMenu(u, '管理者E');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.deactivate) }));
    const confirm = await screen.findByRole('alertdialog', {
      name: m.confirm.deactivateTitle('管理者E'),
    });
    await u.click(within(confirm).getByRole('button', { name: m.confirm.deactivateRun }));
    await passReauth(u);
    expect(await screen.findByText(m.result.deactivated)).toBeInTheDocument();
    const posts = api.calls('POST', '/users/u5/deactivate');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual(posts[0]?.body);
    expect(api.calls('POST', '/auth/reauth')).toHaveLength(1);
  });

  it('無効化（対象が管理者以外）：再認証を求められなければ、ダイアログなしで1回だけ送る', async () => {
    const { api, user: u } = setup({
      'POST /users/u2/deactivate': () =>
        user({ id: 'u2', loginId: 'user02', displayName: '担当者B', isActive: false }),
    });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.deactivate) }));
    const confirm = await screen.findByRole('alertdialog');
    await u.click(within(confirm).getByRole('button', { name: m.confirm.deactivateRun }));
    expect(await screen.findByText(m.result.deactivated)).toBeInTheDocument();
    expect(api.calls('POST', '/users/u2/deactivate')).toHaveLength(1);
    expect(screen.queryByRole('alertdialog', { name: reauthTitle })).not.toBeInTheDocument();
  });

  it('再有効化（対象が管理者）：REAUTH_REQUIRED → 再認証 → 同じ内容で1回だけ送り直し', async () => {
    const users = fixtures();
    users[3] = { ...users[3]!, isActive: false }; // 管理者E を無効にしておく
    const { api, user: u } = setup({
      'GET /users': () => ({ items: users }),
      'POST /users/u5/activate': reauthOnce(() =>
        user({ id: 'u5', loginId: 'admin2', displayName: '管理者E', role: 'admin' }),
      ),
      'POST /auth/reauth': reauthOk,
    });
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await openMenu(u, '管理者E');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.activate) }));
    await passReauth(u);
    expect(await screen.findByText(m.result.activated)).toBeInTheDocument();
    const posts = api.calls('POST', '/users/u5/activate');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual(posts[0]?.body);
  });

  it('再有効化：再認証をやめると送り直さず、エラーも出さない', async () => {
    const users = fixtures();
    users[3] = { ...users[3]!, isActive: false };
    const { api, user: u } = setup({
      'GET /users': () => ({ items: users }),
      'POST /users/u5/activate': () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await openMenu(u, '管理者E');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.activate) }));
    const reauth = await screen.findByRole('alertdialog', { name: reauthTitle });
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/users/u5/activate')).toHaveLength(1);
  });
});

describe('SCR-14 RV1-006・SEC-057 の画面側', { timeout: 60_000 }, () => {
  it('RV1-006：項目の分からない 409 DUPLICATE_VALUE は、編集では表示名の欄に出す', async () => {
    const { user: u } = setup({ 'PATCH /users/u2': () => problemResponse(409, 'DUPLICATE_VALUE') });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const edit = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    const name = within(edit).getByLabelText('表示名（必須）');
    await u.clear(name);
    await enter(u, name, '別名');
    await u.click(within(edit).getByRole('button', { name: m.dialog.submitEdit }));
    await waitFor(() =>
      expect(name).toHaveAccessibleDescription(new RegExp(m.dialog.displayNameDuplicate)),
    );
  });

  it('RV1-006：項目の分からない 409 DUPLICATE_VALUE は、登録ではフォームの上部に出す', async () => {
    const { user: u } = setup({ 'POST /users': () => problemResponse(409, 'DUPLICATE_VALUE') });
    const create = await fillCreate(u, 'member');
    await u.click(within(create).getByRole('button', { name: m.dialog.submitCreate }));
    expect(await within(create).findByRole('alert')).toHaveTextContent(m.dialog.duplicateValue);
  });

  it('SEC-057：コピーしたあと、クリップボードを消す注意を出す（登録コードは別の連絡手段の注意も）', async () => {
    const created = {
      ...user({ id: 'u9', loginId: 'newuser01', displayName: '新人F', role: 'admin' }),
      enrollmentCode: 'ABCDEFGHJKLMNPQR',
    };
    const { user: u } = setup({ 'POST /users': () => jsonResponse(created, { status: 201 }) });
    const dialog = await fillCreate(u, 'admin');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(within(result).queryByText(messages.auth.form.copyGuidance)).not.toBeInTheDocument();
    await u.click(within(result).getByRole('button', { name: m.result.copyCode }));
    expect(await within(result).findByText(m.result.copyCodeGuidance)).toBeInTheDocument();
    await u.click(within(result).getByRole('button', { name: m.result.copyPassword }));
    expect(await within(result).findByText(messages.auth.form.copyGuidance)).toBeInTheDocument();
  });
});
