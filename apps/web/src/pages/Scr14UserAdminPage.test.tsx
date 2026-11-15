import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { User } from '../shared';
import {
  jsonResponse,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
  enter,
} from '../test/helpers';

const m = messages.users;
const HOUR = 3_600_000;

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
  const now = Date.now();
  return [
    // u1 は makeSession の本人（管理者）
    user({
      id: 'u1',
      loginId: 'taro',
      displayName: '山田（営業）',
      role: 'admin',
      mfaEnrolled: true,
    }),
    user({
      id: 'u2',
      loginId: 'user02',
      displayName: '担当者B',
      mustChangePassword: true,
      initialPasswordExpiresAt: new Date(now + 30 * HOUR - 60_000).toISOString(),
    }),
    user({
      id: 'u3',
      loginId: 'user03',
      displayName: '担当者C',
      mustChangePassword: true,
      initialPasswordExpiresAt: new Date(now - HOUR).toISOString(),
    }),
    user({ id: 'u4', loginId: 'user04', displayName: '退職者D', role: 'viewer', isActive: false }),
    user({
      id: 'u5',
      loginId: 'admin2',
      displayName: '管理者E',
      role: 'admin',
      mfaEnrolled: false,
      mfaEnrollCodeExpiresAt: new Date(now + 5 * HOUR - 60_000).toISOString(),
    }),
  ];
}

function setup(routes: Record<string, ApiHandler> = {}, users: User[] = fixtures()) {
  const api = stubApi({
    'GET /auth/session': () => makeSession('admin'),
    'GET /users': () => ({ items: users }),
    ...routes,
  });
  const utils = renderApp('/admin/users');
  return { api, ...utils, user: userEvent.setup() };
}

async function openMenu(user: ReturnType<typeof userEvent.setup>, displayName: string) {
  await user.click(await screen.findByRole('button', { name: m.menu(displayName) }));
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('SCR-14 ユーザー管理：一覧', () => {
  it('列・パスワード列・多要素認証列を表示し、無効なユーザーは既定で隠す', async () => {
    setup();
    expect(await screen.findByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
    const table = await screen.findByRole('table', { name: m.tableLabel });
    for (const col of Object.values(m.col)) {
      expect(within(table).getByRole('columnheader', { name: col })).toBeInTheDocument();
    }
    const row = (id: string) => within(table).getByRole('row', { name: new RegExp(id) });
    expect(row('user02')).toHaveTextContent(m.password.pending(30));
    expect(row('user03')).toHaveTextContent(m.password.expired);
    expect(row('user03')).toHaveTextContent(m.warn); // 警告は記号だけでなく文字でも示す
    expect(row('taro')).toHaveTextContent(m.password.set);
    expect(row('taro')).toHaveTextContent(m.mfa.enrolled);
    expect(row('user02')).toHaveTextContent(m.mfa.none);
    expect(row('admin2')).toHaveTextContent(m.mfa.codeLeft(5));
    expect(within(table).queryByText('user04')).not.toBeInTheDocument();
  });

  it('［無効なユーザーを含む］で無効なユーザーも出す。検索で絞り、0件なら文言', async () => {
    const { user: u } = setup();
    await screen.findByRole('table');
    await u.click(screen.getByRole('checkbox', { name: m.includeInactive }));
    expect(screen.getByText('user04')).toBeInTheDocument();
    await enter(u, screen.getByLabelText(m.search), '担当者B');
    expect(screen.queryByText('user04')).not.toBeInTheDocument();
    expect(screen.getByText('user02')).toBeInTheDocument();
    await u.clear(screen.getByLabelText(m.search));
    await enter(u, screen.getByLabelText(m.search), 'zzzz');
    expect(screen.getByText(m.noMatch)).toBeInTheDocument();
  });

  it('読み込み中は骨組み（aria-busy）を出す', async () => {
    setup({ 'GET /users': () => new Promise<Response>(() => undefined) });
    expect(await screen.findByRole('status', { name: m.loading })).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('取得の失敗：エラーのカードと［再読み込み］。再読み込みで表示される', async () => {
    let n = 0;
    const { user: u } = setup({
      'GET /users': () =>
        ++n <= 2 // 通信の再試行（1回）も失敗させる
          ? problemResponse(500, 'INTERNAL_ERROR', { requestId: 'rq-1' })
          : { items: fixtures() },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(m.loadFailed);
    expect(screen.getByText('rq-1')).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: m.reload }));
    expect(await screen.findByRole('table')).toBeInTheDocument();
  });

  it('管理者以外は SCR-E「権限なし」、スマートフォンの管理者は「PC で操作してください」', async () => {
    stubApi({ 'GET /auth/session': () => makeSession('member') });
    renderApp('/admin/users');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
    vi.unstubAllGlobals();
    setPhone(true);
    stubApi({ 'GET /auth/session': () => makeSession('admin') });
    renderApp('/admin/users');
    expect(
      await screen.findByRole('heading', { level: 1, name: messages.error.pcOnly.title }),
    ).toBeInTheDocument();
  });
});

describe('SCR-14 ユーザー管理：操作メニュー', () => {
  it('自分の行：無効化・再設定・MFA 初期化は理由つきで無効。他の管理者の MFA 初期化は有効', async () => {
    const { user: u } = setup();
    await openMenu(u, '山田（営業）');
    expect(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) })).toBeEnabled();
    const mfa = screen.getByRole('menuitem', { name: new RegExp(m.actions.resetMfa) });
    expect(mfa).toBeDisabled();
    expect(mfa).toHaveTextContent(m.reason.selfMfa);
    expect(screen.getByRole('menuitem', { name: new RegExp(m.actions.deactivate) })).toBeDisabled();
    expect(
      screen.getByRole('menuitem', { name: new RegExp(m.actions.resetPassword) }),
    ).toBeDisabled();
  });

  it('担当者の行：MFA 初期化は管理者のみの理由で無効。匿名化は無効なユーザーだけ', async () => {
    const { user: u } = setup();
    await openMenu(u, '担当者B');
    expect(
      screen.getByRole('menuitem', { name: new RegExp(m.actions.resetMfa) }),
    ).toHaveTextContent(m.reason.adminOnly);
    expect(screen.getByRole('menuitem', { name: new RegExp(m.actions.anonymize) })).toBeDisabled();
  });
});

describe('SCR-14 ユーザー管理：登録', () => {
  async function fillCreate(u: ReturnType<typeof userEvent.setup>, role: string) {
    await u.click(await screen.findByRole('button', { name: m.create }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.createTitle });
    await enter(u, within(dialog).getByLabelText('ログインID（必須）'), 'NewUser01');
    await enter(u, within(dialog).getByLabelText('表示名（必須）'), '新人Ｆ');
    await u.selectOptions(within(dialog).getByLabelText('権限（必須）'), role);
    await enter(u, within(dialog).getByLabelText('初期パスワード（必須）'), 'Initial-Pass-1');
    return dialog;
  }

  it('担当者の登録：ID は小文字・表示名は NFKC で送り、結果に初期パスワードを1度だけ出す', async () => {
    const created = user({
      id: 'u9',
      loginId: 'newuser01',
      displayName: '新人F',
      mustChangePassword: true,
      initialPasswordExpiresAt: '2026-11-18T10:32:00+09:00',
    });
    const { api, user: u } = setup({ 'POST /users': () => jsonResponse(created, { status: 201 }) });
    const dialog = await fillCreate(u, 'member');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(api.calls('POST', '/users')[0]?.body).toEqual({
      loginId: 'newuser01',
      displayName: '新人F',
      role: 'member',
      initialPassword: 'Initial-Pass-1',
    });
    expect(within(result).getByTestId('result-password')).toHaveTextContent('Initial-Pass-1');
    expect(within(result).getByText(m.result.passwordLead)).toBeInTheDocument();
    expect(within(result).getByText(/有効期限：2026\/11\/18 10:32（72時間）/)).toBeInTheDocument();
    expect(within(result).queryByTestId('result-code')).not.toBeInTheDocument();
    await u.click(within(result).getByRole('button', { name: m.result.close }));
    await waitFor(() => expect(screen.queryByText('Initial-Pass-1')).not.toBeInTheDocument());
  });

  it('［自動で作る］：16文字（英字と数字を含む）が入る', async () => {
    const { user: u } = setup();
    await u.click(await screen.findByRole('button', { name: m.create }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.createTitle });
    await u.click(within(dialog).getByRole('button', { name: m.dialog.generate }));
    const value = within(dialog).getByLabelText<HTMLInputElement>('初期パスワード（必須）').value;
    expect(value).toHaveLength(16);
    expect(value).toMatch(/[A-Za-z]/);
    expect(value).toMatch(/[0-9]/);
  });

  it('画面の検査：ID の形式・必須・パスワード条件（送信しない）', async () => {
    const { api, user: u } = setup();
    await u.click(await screen.findByRole('button', { name: m.create }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.createTitle });
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    expect(await within(dialog).findByText(messages.auth.form.summary(3))).toBeInTheDocument();
    await enter(u, within(dialog).getByLabelText('ログインID（必須）'), '_bad id');
    expect(
      (await within(dialog).findAllByText(new RegExp(m.dialog.loginIdFormat))).length,
    ).toBeGreaterThan(0);
    expect(api.calls('POST', '/users')).toHaveLength(0);
  });

  it('ID の重複（409）：その項目に文言', async () => {
    const { user: u } = setup({
      'POST /users': () =>
        problemResponse(409, 'DUPLICATE_VALUE', {
          errors: [{ field: 'loginId', code: 'DUPLICATE', message: 'x' }],
        }),
    });
    const dialog = await fillCreate(u, 'member');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    const field = within(dialog).getByLabelText('ログインID（必須）');
    await waitFor(() =>
      expect(field).toHaveAccessibleDescription(new RegExp(m.dialog.loginIdDuplicate)),
    );
  });

  it('サーバーの検査（漏えい済み）：初期パスワードの欄に文言', async () => {
    const { user: u } = setup({
      'POST /users': () =>
        problemResponse(400, 'VALIDATION_FAILED', {
          errors: [{ field: 'initialPassword', code: 'PASSWORD_BREACHED', message: 'x' }],
        }),
    });
    const dialog = await fillCreate(u, 'member');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    await waitFor(() =>
      expect(within(dialog).getByLabelText('初期パスワード（必須）')).toHaveAccessibleDescription(
        new RegExp(messages.auth.password.breached),
      ),
    );
  });

  it('管理者の登録：確認 → 再認証（REAUTH_REQUIRED）→ 同じ内容で1回だけ送り直し → 初期パスワードと登録コードを別々に表示', async () => {
    const created = {
      ...user({
        id: 'u9',
        loginId: 'newuser01',
        displayName: '新人F',
        role: 'admin',
        mustChangePassword: true,
        initialPasswordExpiresAt: '2026-11-18T10:32:00+09:00',
      }),
      enrollmentCode: 'ABCDEFGHJKLMNPQR',
      mfaEnrollCodeExpiresAt: '2026-11-17T10:32:00+09:00',
    };
    let first = true;
    const { api, user: u } = setup({
      'POST /users': () => {
        if (first) {
          first = false;
          return problemResponse(403, 'REAUTH_REQUIRED');
        }
        return jsonResponse(created, { status: 201 });
      },
      'POST /auth/reauth': () => ({ reauthExpiresAt: '2026-11-15T10:05:00+09:00' }),
    });
    const dialog = await fillCreate(u, 'admin');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));

    // 操作の確認（最初の焦点は［やめる］）
    const confirm = await screen.findByRole('alertdialog', { name: m.confirm.adminTitle });
    expect(within(confirm).getByText(m.confirm.adminBody)).toBeInTheDocument();
    expect(within(confirm).getByRole('button', { name: m.confirm.cancel })).toHaveFocus();
    await u.click(within(confirm).getByRole('button', { name: m.confirm.adminRun }));

    // 再認証
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    const code = within(reauth).getByLabelText('確認コード（必須）');
    await waitFor(() => expect(code).toHaveFocus());
    await enter(u, code, '123456');
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.submit }));

    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(api.calls('POST', '/auth/reauth')[0]?.body).toEqual({ code: '123456' });
    const posts = api.calls('POST', '/users');
    expect(posts).toHaveLength(2);
    expect(posts[1]?.body).toEqual(posts[0]?.body);
    expect(within(result).getByTestId('result-password')).toHaveTextContent('Initial-Pass-1');
    expect(within(result).getByTestId('result-code')).toHaveTextContent('ABCD-EFGH-JKLM-NPQR');
    expect(within(result).getByText(m.result.codeWarn)).toBeInTheDocument();
    expect(within(result).getAllByRole('button', { name: m.result.copyCode })).toHaveLength(1);
    expect(within(result).getAllByRole('button', { name: m.result.copyPassword })).toHaveLength(1);
  });

  it('再認証をやめる：操作は送り直されず、入力はそのまま', async () => {
    const { api, user: u } = setup({
      'POST /users': () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    const dialog = await fillCreate(u, 'admin');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/users')).toHaveLength(1);
    expect(within(dialog).getByLabelText('ログインID（必須）')).toHaveValue('NewUser01');
  });

  it('再認証のコードが違う：同じ文言を出し、入力欄は閉じない', async () => {
    const { user: u } = setup({
      'POST /users': () => problemResponse(403, 'REAUTH_REQUIRED'),
      'POST /auth/reauth': () => problemResponse(401, 'MFA_CODE_INVALID'),
    });
    const dialog = await fillCreate(u, 'admin');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
    await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    await enter(u, within(reauth).getByLabelText('確認コード（必須）'), '000000');
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.submit }));
    expect(
      await within(reauth).findByText(new RegExp('確認コードが正しくありません')),
    ).toBeInTheDocument();
    expect(within(reauth).getByLabelText('確認コード（必須）')).toHaveValue('000000');
  });
});

describe('SCR-14 ユーザー管理：編集・無効化・再有効化', () => {
  it('編集：変更した項目だけを版番号つきで送る。本人の権限は変えられない', async () => {
    const updated = user({ id: 'u2', loginId: 'user02', displayName: '担当者B2' });
    const { api, user: u } = setup({ 'PATCH /users/u2': () => updated });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    const name = within(dialog).getByLabelText('表示名（必須）');
    await u.clear(name);
    await enter(u, name, '担当者B2');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitEdit }));
    await waitFor(() => expect(api.calls('PATCH', '/users/u2')).toHaveLength(1));
    expect(api.calls('PATCH', '/users/u2')[0]?.body).toEqual({
      version: 3,
      displayName: '担当者B2',
    });
    expect(await screen.findByText(m.result.updated)).toBeInTheDocument();
  });

  it('本人の編集：権限の欄は無効', async () => {
    const { user: u } = setup();
    await openMenu(u, '山田（営業）');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    expect(within(dialog).getByLabelText('権限（必須）')).toBeDisabled();
  });

  it('変更なしで保存すると、その旨を示して送らない', async () => {
    const { api, user: u } = setup();
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitEdit }));
    expect(await within(dialog).findByText(m.dialog.noChange)).toBeInTheDocument();
    expect(api.calls('PATCH', '/users/u2')).toHaveLength(0);
  });

  it('版の競合（409）：最新を読み込み、やり直しを案内する', async () => {
    let list = 0;
    const { user: u } = setup({
      'GET /users': () => {
        list += 1;
        return { items: fixtures() };
      },
      'PATCH /users/u2': () => problemResponse(409, 'VERSION_CONFLICT'),
    });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    const name = within(dialog).getByLabelText('表示名（必須）');
    await u.clear(name);
    await enter(u, name, '別名');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitEdit }));
    expect(await screen.findByText(m.dialog.conflict)).toBeInTheDocument();
    await waitFor(() => expect(list).toBeGreaterThanOrEqual(2));
  });

  it('無効化：確認（最初の焦点は［やめる］）→ 送信。管理者が1名になる場合は警告', async () => {
    const users = fixtures().filter((x) => x.id !== 'u5' && x.id !== 'u4');
    users.push(
      user({
        id: 'u6',
        loginId: 'admin3',
        displayName: '管理者G',
        role: 'admin',
        mfaEnrolled: true,
      }),
    );
    const { api, user: u } = setup(
      {
        'POST /users/u6/deactivate': () =>
          user({ id: 'u6', loginId: 'admin3', displayName: '管理者G', isActive: false }),
      },
      users,
    );
    await openMenu(u, '管理者G');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.deactivate) }));
    const dialog = await screen.findByRole('alertdialog', {
      name: m.confirm.deactivateTitle('管理者G'),
    });
    expect(within(dialog).getByText(m.confirm.deactivateBody)).toBeInTheDocument();
    expect(within(dialog).getByText(m.confirm.deactivateLastAdmin)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: m.confirm.cancel })).toHaveFocus();
    await u.click(within(dialog).getByRole('button', { name: m.confirm.deactivateRun }));
    await waitFor(() => expect(api.calls('POST', '/users/u6/deactivate')).toHaveLength(1));
    expect(api.calls('POST', '/users/u6/deactivate')[0]?.body).toEqual({ version: 3 });
    expect(await screen.findByText(m.result.deactivated)).toBeInTheDocument();
  });

  it('無効化：管理者が2名以上残るなら警告は出さない。やめると何も送らない', async () => {
    const { api, user: u } = setup();
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.deactivate) }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).queryByText(m.confirm.deactivateLastAdmin)).not.toBeInTheDocument();
    await u.click(within(dialog).getByRole('button', { name: m.confirm.cancel }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(api.calls('POST', '/users/u2/deactivate')).toHaveLength(0);
  });

  it('再有効化：確認なしで送る', async () => {
    const { api, user: u } = setup({
      'POST /users/u4/activate': () =>
        user({ id: 'u4', loginId: 'user04', displayName: '退職者D' }),
    });
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await openMenu(u, '退職者D');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.activate) }));
    await waitFor(() => expect(api.calls('POST', '/users/u4/activate')).toHaveLength(1));
    expect(await screen.findByText(m.result.activated)).toBeInTheDocument();
  });
});

describe('SCR-14 ユーザー管理：再設定・MFA 初期化・匿名化', () => {
  it('パスワードの再設定：入力 → 結果に新しい初期パスワード', async () => {
    const updated = user({
      id: 'u2',
      loginId: 'user02',
      displayName: '担当者B',
      mustChangePassword: true,
      initialPasswordExpiresAt: '2026-11-18T10:32:00+09:00',
    });
    const { api, user: u } = setup({ 'POST /users/u2/password-reset': () => updated });
    await openMenu(u, '担当者B');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.resetPassword) }));
    const dialog = await screen.findByRole('dialog', { name: m.dialog.resetTitle });
    await enter(u, within(dialog).getByLabelText('初期パスワード（必須）'), 'Reset-Pass-2026');
    await u.click(within(dialog).getByRole('button', { name: m.dialog.submitReset }));
    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(api.calls('POST', '/users/u2/password-reset')[0]?.body).toEqual({
      version: 3,
      initialPassword: 'Reset-Pass-2026',
    });
    expect(within(result).getByTestId('result-password')).toHaveTextContent('Reset-Pass-2026');
  });

  it('MFA 初期化（他の管理者）：確認 → 再認証 → 登録コードを1度だけ表示', async () => {
    let first = true;
    const { api, user: u } = setup({
      'POST /users/u5/mfa-reset': () => {
        if (first) {
          first = false;
          return problemResponse(403, 'REAUTH_REQUIRED');
        }
        return {
          ...user({ id: 'u5', loginId: 'admin2', displayName: '管理者E', role: 'admin' }),
          enrollmentCode: 'WXYZWXYZWXYZWXYZ',
        };
      },
      'POST /auth/reauth': () => ({ reauthExpiresAt: '2026-11-15T10:05:00+09:00' }),
    });
    await openMenu(u, '管理者E');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.resetMfa) }));
    const confirm = await screen.findByRole('alertdialog', {
      name: m.confirm.resetMfaTitle('管理者E'),
    });
    expect(within(confirm).getByText(m.confirm.resetMfaBody)).toBeInTheDocument();
    await u.click(within(confirm).getByRole('button', { name: m.confirm.resetMfaRun }));
    const reauth = await screen.findByRole('alertdialog', { name: messages.auth.reauth.title });
    await enter(u, within(reauth).getByLabelText('確認コード（必須）'), '654321');
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.submit }));
    const result = await screen.findByRole('dialog', { name: new RegExp(m.result.title) });
    expect(within(result).getByTestId('result-code')).toHaveTextContent('WXYZ-WXYZ-WXYZ-WXYZ');
    expect(api.calls('POST', '/users/u5/mfa-reset')).toHaveLength(2);
    await u.click(within(result).getByRole('button', { name: m.result.close }));
    await waitFor(() => expect(screen.queryByText('WXYZ-WXYZ-WXYZ-WXYZ')).not.toBeInTheDocument());
  });

  it('匿名化：無効なユーザーだけ。ログインID を入力するまで［匿名化する］は押せない', async () => {
    const { api, user: u } = setup({
      'POST /users/u4/anonymize': () =>
        user({ id: 'u4', loginId: 'anon-0001', displayName: '匿名化済み-0001', isActive: false }),
    });
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await openMenu(u, '退職者D');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.anonymize) }));
    const dialog = await screen.findByRole('alertdialog', {
      name: m.confirm.anonymizeTitle('退職者D'),
    });
    expect(within(dialog).getByText(new RegExp('元に戻せません'))).toBeInTheDocument();
    expect(within(dialog).getByText(m.confirm.anonymizeType('user04'))).toBeInTheDocument();
    expect(within(dialog).getByText(m.confirm.anonymizeMemo)).toBeInTheDocument();
    const run = within(dialog).getByRole('button', { name: m.confirm.anonymizeRun });
    expect(run).toBeDisabled();
    await enter(u, within(dialog).getByLabelText(m.confirm.anonymizeInput), 'user0');
    expect(run).toBeDisabled();
    await enter(u, within(dialog).getByLabelText(m.confirm.anonymizeInput), '4');
    expect(run).toBeEnabled();
    await u.click(run);
    await waitFor(() => expect(api.calls('POST', '/users/u4/anonymize')).toHaveLength(1));
    expect(await screen.findByText(m.result.anonymized)).toBeInTheDocument();
  });

  it('匿名化で有効なユーザー（USER_ACTIVE 409）：ダイアログ内に文言を出す', async () => {
    const users = fixtures();
    users[3] = { ...users[3]!, isActive: false };
    const { user: u } = setup(
      { 'POST /users/u4/anonymize': () => problemResponse(409, 'USER_ACTIVE') },
      users,
    );
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await openMenu(u, '退職者D');
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.anonymize) }));
    const dialog = await screen.findByRole('alertdialog');
    await enter(u, within(dialog).getByLabelText(m.confirm.anonymizeInput), 'user04');
    await u.click(within(dialog).getByRole('button', { name: m.confirm.anonymizeRun }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(m.dialog.userActive);
  });
});
