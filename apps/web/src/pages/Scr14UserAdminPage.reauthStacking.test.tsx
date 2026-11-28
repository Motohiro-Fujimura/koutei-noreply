import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { User } from '../shared';
import { dialogZIndex, topmostDialog } from '../test/dialogStack';
import {
  enter,
  makeSession,
  problemResponse,
  renderApp,
  setPhone,
  stubApi,
  type ApiHandler,
} from '../test/helpers';

/**
 * BUG-009：別のダイアログ（ユーザーの登録・編集・パスワードの再設定・確認）が開いたまま
 * 再認証のダイアログが出るとき、再認証のダイアログが最前面にあり、操作できること。
 * jsdom は描画しないので、前面の判定は test/dialogStack.ts の規則（z-index → DOM の順）で行う。
 */
const m = messages.users;
const reauthTitle = messages.auth.reauth.title;
const codeLabel = '確認コード（必須）';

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
    user({ id: 'u5', loginId: 'admin2', displayName: '管理者E', role: 'admin', mfaEnrolled: true }),
  ];
}

function setup(routes: Record<string, ApiHandler> = {}) {
  const api = stubApi({
    'GET /auth/session': () => makeSession('admin'),
    'GET /users': () => ({ items: fixtures() }),
    ...routes,
  });
  renderApp('/admin/users', { portals: true });
  return { api, user: userEvent.setup() };
}

type U = ReturnType<typeof userEvent.setup>;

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

async function openMenu(u: U, displayName: string) {
  await u.click(await screen.findByRole('button', { name: m.menu(displayName) }));
}

/**
 * 開いたメニューの項目。portals: true では Popover の hideDetached が効き、jsdom（大きさがすべて 0）では
 * メニューに display: none が付く。test/helpers.tsx の renderApp が無効にしている（RVF-031）。
 */
function menuItem(name: RegExp) {
  return screen.findByRole('menuitem', { name });
}

async function openCreateAsAdmin(u: U) {
  await u.click(await screen.findByRole('button', { name: m.create }));
  const dialog = await screen.findByRole('dialog', { name: m.dialog.createTitle });
  await enter(u, within(dialog).getByLabelText('ログインID（必須）'), 'NewUser01');
  await enter(u, within(dialog).getByLabelText('表示名（必須）'), '新人Ｆ');
  await u.selectOptions(within(dialog).getByLabelText('権限（必須）'), 'admin');
  await enter(u, within(dialog).getByLabelText('初期パスワード（必須）'), 'Initial-Pass-1');
  await u.click(within(dialog).getByRole('button', { name: m.dialog.submitCreate }));
  await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
  return dialog;
}

/** 再認証のダイアログが、開いているほかのどのダイアログより前面にあり、焦点が確認コードの欄にある */
async function expectReauthOnTop(behind: HTMLElement) {
  const reauth = await screen.findByRole('alertdialog', { name: reauthTitle });
  expect(behind).toBeInTheDocument(); // 背面のダイアログは開いたまま
  // 閉じかけ（遷移中）の確認のダイアログが消えるのを待ってから比べる
  await waitFor(() => expect(topmostDialog()).toBe(reauth));
  expect(dialogZIndex(reauth)).toBeGreaterThan(dialogZIndex(behind) ?? Infinity);
  await waitFor(() => expect(within(reauth).getByLabelText(codeLabel)).toHaveFocus());
  return reauth;
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

describe('BUG-009 再認証のダイアログの重なり順（SCR-14）', { timeout: 60_000 }, () => {
  it('管理者の登録：再認証のダイアログが登録のダイアログより前面に出て、コードを入れると登録が終わる', async () => {
    const created = {
      ...user({ id: 'u9', loginId: 'newuser01', displayName: '新人Ｆ', role: 'admin' }),
      enrollmentCode: 'ABCDEFGHJKLMNPQR',
    };
    const { api, user: u } = setup({
      'POST /users': reauthOnce(() => created),
      'POST /auth/reauth': reauthOk,
    });
    const form = await openCreateAsAdmin(u);
    const reauth = await expectReauthOnTop(form);

    await enter(u, within(reauth).getByLabelText(codeLabel), '123456');
    await u.click(within(reauth).getByRole('button', { name: messages.auth.reauth.submit }));
    expect(
      await screen.findByRole('dialog', { name: new RegExp(m.result.title) }),
    ).toBeInTheDocument();
    expect(api.calls('POST', '/users')).toHaveLength(2);
  });

  it('管理者の登録：Tab は再認証のダイアログの中を回り、Esc は再認証だけを閉じる（登録のダイアログと入力は残る）', async () => {
    const { api, user: u } = setup({
      'POST /users': () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    const form = await openCreateAsAdmin(u);
    const reauth = await expectReauthOnTop(form);

    for (let i = 0; i < 5; i++) {
      await u.tab();
      expect(reauth.contains(document.activeElement)).toBe(true);
    }
    await u.tab({ shift: true });
    expect(reauth.contains(document.activeElement)).toBe(true);

    await u.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
    );
    // 登録のダイアログは閉じず、入力が残り、送信中の表示も解ける
    const still = screen.getByRole('dialog', { name: m.dialog.createTitle });
    expect(within(still).getByLabelText('ログインID（必須）')).toHaveValue('NewUser01');
    expect(within(still).getByRole('button', { name: m.dialog.submitCreate })).toBeEnabled();
    await waitFor(() => expect(topmostDialog()).toBe(still));
    expect(api.calls('POST', '/users')).toHaveLength(1);
  });

  it('権限の変更（担当者→管理者）：再認証のダイアログが編集のダイアログより前面に出る', async () => {
    const { user: u } = setup({ 'PATCH /users/u2': () => problemResponse(403, 'REAUTH_REQUIRED') });
    await openMenu(u, '担当者B');
    await u.click(await menuItem(new RegExp(m.actions.edit)));
    const form = await screen.findByRole('dialog', { name: m.dialog.editTitle });
    await u.selectOptions(within(form).getByLabelText('権限（必須）'), 'admin');
    await u.click(within(form).getByRole('button', { name: m.dialog.submitEdit }));
    await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
    await expectReauthOnTop(form);
  });

  it('パスワードの再設定：再認証のダイアログが再設定のダイアログより前面に出る', async () => {
    const { user: u } = setup({
      'POST /users/u2/password-reset': () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    await openMenu(u, '担当者B');
    await u.click(await menuItem(new RegExp(m.actions.resetPassword)));
    const form = await screen.findByRole('dialog', { name: m.dialog.resetTitle });
    await enter(u, within(form).getByLabelText('初期パスワード（必須）'), 'Reset-Pass-2026');
    await u.click(within(form).getByRole('button', { name: m.dialog.submitReset }));
    await expectReauthOnTop(form);
  });

  it('多要素認証の初期化：再認証のダイアログが確認のダイアログより前面に出る', async () => {
    const { user: u } = setup({
      'POST /users/u5/mfa-reset': () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    await openMenu(u, '管理者E');
    await u.click(await menuItem(new RegExp(m.actions.resetMfa)));
    const confirm = await screen.findByRole('alertdialog', {
      name: m.confirm.resetMfaTitle('管理者E'),
    });
    await u.click(within(confirm).getByRole('button', { name: m.confirm.resetMfaRun }));
    await expectReauthOnTop(confirm);
  });

  // RVF-015：管理者にする確認を挟む経路で、再認証を取り消したあとの焦点は背面のダイアログの送信のボタン（設計 5.13・9.3）
  describe.each([
    ['Esc', async (u: U) => u.keyboard('{Escape}')],
    [
      '［やめる］',
      async (u: U) =>
        u.click(
          within(screen.getByRole('alertdialog', { name: reauthTitle })).getByRole('button', {
            name: messages.auth.reauth.cancel,
          }),
        ),
    ],
  ])('再認証を %s で閉じたあとの焦点', (_name, cancel) => {
    it('管理者の登録：登録のダイアログの送信のボタンへ戻る', async () => {
      const { user: u } = setup({ 'POST /users': () => problemResponse(403, 'REAUTH_REQUIRED') });
      const form = await openCreateAsAdmin(u);
      await expectReauthOnTop(form);
      await cancel(u);
      await waitFor(() =>
        expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
      );
      const submit = within(form).getByRole('button', { name: m.dialog.submitCreate });
      await waitFor(() => expect(submit).toBeEnabled());
      await waitFor(() => expect(submit).toHaveFocus());
    });

    it('権限の変更（担当者→管理者）：編集のダイアログの送信のボタンへ戻る', async () => {
      const { user: u } = setup({
        'PATCH /users/u2': () => problemResponse(403, 'REAUTH_REQUIRED'),
      });
      await openMenu(u, '担当者B');
      await u.click(await menuItem(new RegExp(m.actions.edit)));
      const form = await screen.findByRole('dialog', { name: m.dialog.editTitle });
      await u.selectOptions(within(form).getByLabelText('権限（必須）'), 'admin');
      await u.click(within(form).getByRole('button', { name: m.dialog.submitEdit }));
      await u.click(await screen.findByRole('button', { name: m.confirm.adminRun }));
      await expectReauthOnTop(form);
      await cancel(u);
      await waitFor(() =>
        expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
      );
      const submit = within(form).getByRole('button', { name: m.dialog.submitEdit });
      await waitFor(() => expect(submit).toBeEnabled());
      await waitFor(() => expect(submit).toHaveFocus());
    });

    // RVF-025：確認を経ない経路（パスワードの再設定・管理者から他の権限への変更）でも同じ
    it('パスワードの再設定（確認なし）：再設定のダイアログの送信のボタンへ戻る', async () => {
      const { user: u } = setup({
        'POST /users/u2/password-reset': () => problemResponse(403, 'REAUTH_REQUIRED'),
      });
      await openMenu(u, '担当者B');
      await u.click(await menuItem(new RegExp(m.actions.resetPassword)));
      const form = await screen.findByRole('dialog', { name: m.dialog.resetTitle });
      await u.click(within(form).getByRole('button', { name: m.dialog.generate }));
      await u.click(within(form).getByRole('button', { name: m.dialog.submitReset }));
      await expectReauthOnTop(form);
      await cancel(u);
      await waitFor(() =>
        expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
      );
      const submit = within(form).getByRole('button', { name: m.dialog.submitReset });
      await waitFor(() => expect(submit).toBeEnabled());
      await waitFor(() => expect(submit).toHaveFocus());
    });

    it('権限の変更（管理者→担当者。確認なし）：編集のダイアログの送信のボタンへ戻る', async () => {
      const { user: u } = setup({
        'PATCH /users/u5': () => problemResponse(403, 'REAUTH_REQUIRED'),
      });
      await openMenu(u, '管理者E');
      await u.click(await menuItem(new RegExp(m.actions.edit)));
      const form = await screen.findByRole('dialog', { name: m.dialog.editTitle });
      await u.selectOptions(within(form).getByLabelText('権限（必須）'), 'member');
      await u.click(within(form).getByRole('button', { name: m.dialog.submitEdit }));
      await expectReauthOnTop(form);
      await cancel(u);
      await waitFor(() =>
        expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
      );
      const submit = within(form).getByRole('button', { name: m.dialog.submitEdit });
      await waitFor(() => expect(submit).toBeEnabled());
      await waitFor(() => expect(submit).toHaveFocus());
    });
  });

  it('多要素認証の初期化：Esc は再認証だけを閉じ、確認のダイアログは開いたまま（確認は実行中は Esc を受けない設定。RVF-016）', async () => {
    const { api, user: u } = setup({
      'POST /users/u5/mfa-reset': () => problemResponse(403, 'REAUTH_REQUIRED'),
    });
    await openMenu(u, '管理者E');
    await u.click(await menuItem(new RegExp(m.actions.resetMfa)));
    const confirm = await screen.findByRole('alertdialog', {
      name: m.confirm.resetMfaTitle('管理者E'),
    });
    await u.click(within(confirm).getByRole('button', { name: m.confirm.resetMfaRun }));
    await expectReauthOnTop(confirm);
    await u.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: reauthTitle })).toBeNull(),
    );
    expect(
      screen.getByRole('alertdialog', { name: m.confirm.resetMfaTitle('管理者E') }),
    ).toBeInTheDocument();
    expect(api.calls('POST', '/users/u5/mfa-reset')).toHaveLength(1);
  });
});
