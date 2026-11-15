import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages';
import type { User } from '../shared';
import { enter, makeSession, renderApp, setPhone, stubApi } from '../test/helpers';

/**
 * 入力の破棄の確認（設計 6.2）：SCR-14 のダイアログ。入力が変わっていれば、
 * ［やめる］・Esc で「入力中の内容は保存されていません。破棄しますか？」を出す。変わっていなければそのまま閉じる。
 */
const m = messages.users;
const dm = m.dialog;
const discard = messages.common.discard;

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

const USERS: User[] = [
  user({
    id: 'u1',
    loginId: 'taro',
    displayName: '山田（営業）',
    role: 'admin',
    mfaEnrolled: true,
  }),
  user({ id: 'u2', loginId: 'user02', displayName: '担当者B' }),
  user({ id: 'u4', loginId: 'user04', displayName: '退職者D', role: 'viewer', isActive: false }),
];

function setup() {
  const api = stubApi({
    'GET /auth/session': () => makeSession('admin'),
    'GET /users': () => ({ items: USERS }),
  });
  renderApp('/admin/users');
  return { api, user: userEvent.setup() };
}

beforeEach(() => setPhone(false));
afterEach(() => vi.unstubAllGlobals());

const closed = (name: string) =>
  waitFor(() => expect(screen.queryByRole('dialog', { name })).not.toBeInTheDocument());

describe('SCR-14 入力の破棄の確認', () => {
  it('登録：入力がなければ［やめる］・Esc は確認なしで閉じる', async () => {
    const { user: u } = setup();
    await u.click(await screen.findByRole('button', { name: m.create }));
    const dialog = await screen.findByRole('dialog', { name: dm.createTitle });
    await u.click(within(dialog).getByRole('button', { name: dm.cancel }));
    await closed(dm.createTitle);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await u.click(screen.getByRole('button', { name: m.create }));
    await screen.findByRole('dialog', { name: dm.createTitle });
    await u.keyboard('{Escape}');
    await closed(dm.createTitle);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('登録：入力があれば［やめる］で破棄の確認。［編集に戻る］で入力を残し、［破棄する］で閉じる', async () => {
    const { api, user: u } = setup();
    await u.click(await screen.findByRole('button', { name: m.create }));
    const dialog = await screen.findByRole('dialog', { name: dm.createTitle });
    await enter(u, within(dialog).getByLabelText('ログインID（必須）'), 'newuser');

    await u.click(within(dialog).getByRole('button', { name: dm.cancel }));
    const ask = await screen.findByRole('alertdialog', { name: discard.title });
    expect(ask).toHaveTextContent(discard.body);
    expect(within(ask).getByRole('button', { name: discard.back })).toHaveFocus();
    await u.click(within(ask).getByRole('button', { name: discard.back }));
    expect(within(dialog).getByLabelText('ログインID（必須）')).toHaveValue('newuser');

    await u.click(within(dialog).getByRole('button', { name: dm.cancel }));
    const again = await screen.findByRole('alertdialog', { name: discard.title });
    await u.click(within(again).getByRole('button', { name: discard.run }));
    await closed(dm.createTitle);
    expect(api.requests.filter((r) => r.method !== 'GET')).toHaveLength(0);
  });

  it('登録：入力があれば Esc でも破棄の確認（確認の Esc は［編集に戻る］と同じ）', async () => {
    const { user: u } = setup();
    await u.click(await screen.findByRole('button', { name: m.create }));
    const dialog = await screen.findByRole('dialog', { name: dm.createTitle });
    await enter(u, within(dialog).getByLabelText('表示名（必須）'), '新人');
    await u.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog', { name: discard.title })).toBeInTheDocument();
    await u.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: discard.title })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('dialog', { name: dm.createTitle })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('表示名（必須）')).toHaveValue('新人');
  });

  it('編集：表示名を変えたら確認。元の値に戻せば確認なしで閉じる', async () => {
    const { user: u } = setup();
    await u.click(await screen.findByRole('button', { name: m.menu('担当者B') }));
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.edit) }));
    const dialog = await screen.findByRole('dialog', { name: dm.editTitle });
    const name = within(dialog).getByLabelText('表示名（必須）');
    await u.clear(name);
    await enter(u, name, '担当者Bb');
    await u.click(within(dialog).getByRole('button', { name: dm.cancel }));
    const ask = await screen.findByRole('alertdialog', { name: discard.title });
    await u.click(within(ask).getByRole('button', { name: discard.back }));

    await u.clear(name);
    await enter(u, name, '担当者B');
    await u.click(within(dialog).getByRole('button', { name: dm.cancel }));
    await closed(dm.editTitle);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('匿名化の確認入力：入力があるあいだ、［やめる］で破棄の確認。入力がなければそのまま閉じる', async () => {
    const { user: u } = setup();
    await u.click(await screen.findByRole('checkbox', { name: m.includeInactive }));
    await u.click(await screen.findByRole('button', { name: m.menu('退職者D') }));
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.anonymize) }));
    const title = m.confirm.anonymizeTitle('退職者D');
    const confirm = await screen.findByRole('alertdialog', { name: title });
    await u.click(within(confirm).getByRole('button', { name: m.confirm.cancel }));
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: title })).not.toBeInTheDocument(),
    );

    await u.click(screen.getByRole('button', { name: m.menu('退職者D') }));
    await u.click(screen.getByRole('menuitem', { name: new RegExp(m.actions.anonymize) }));
    const second = await screen.findByRole('alertdialog', { name: title });
    await enter(u, within(second).getByLabelText(m.confirm.anonymizeInput), 'user0');
    await u.click(within(second).getByRole('button', { name: m.confirm.cancel }));
    const ask = await screen.findByRole('alertdialog', { name: discard.title });
    await u.click(within(ask).getByRole('button', { name: discard.run }));
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: title })).not.toBeInTheDocument(),
    );
  });
});
