import { MantineProvider } from '@mantine/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetActivity } from '../../api/activity';
import { createQueryClient } from '../../api/queryClient';
import { AppModal } from '../../components/AppModal';
import { messages } from '../../messages';
import { makeSession, stubApi } from '../../test/helpers';
import { ReauthDialog } from './ReauthDialog';
import { SessionExpiryWarning } from './SessionExpiryWarning';

/**
 * RVF-016（設計 5.12.2）：重なったダイアログで、Esc は最前面の 1 つだけを閉じる。
 * 本番と同じ共有のポータルで描く（MantineProvider の env を 'test' にしない。5.12.1 の決まり 4）。
 * 受入条件 1〜7 に対応する。8 は、AppModal の最前面の判定を外すと、これらが失敗すること。
 */
const reauthTitle = messages.auth.reauth.title;
const pageTitle = 'ふつうのダイアログ';
const idleTitle = messages.auth.expiry.idleTitle;
const absoluteTitle = messages.auth.expiry.absoluteTitle;

type WarningKind = 'none' | 'absolute' | 'idle';

function sessionFor(kind: WarningKind) {
  const s = makeSession('admin');
  if (kind === 'absolute') s.absoluteExpiresAt = new Date(Date.now() + 4 * 60_000).toISOString();
  if (kind === 'idle') s.idleExpiresAt = new Date(Date.now() + 4 * 60_000).toISOString();
  return s;
}

function Harness({
  page,
  reauth,
  warning,
  onReauthCancel,
}: {
  page: boolean;
  reauth: boolean;
  warning: WarningKind;
  onReauthCancel: () => void;
}) {
  const [pageOpen, setPageOpen] = useState(page);
  const [reauthOpen, setReauthOpen] = useState(reauth);
  const [client] = useState(() => createQueryClient());
  return (
    <MantineProvider>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/admin/users']}>
          <AppModal opened={pageOpen} onClose={() => setPageOpen(false)} title={pageTitle} centered>
            <input aria-label="入力" defaultValue="入力中の値" />
          </AppModal>
          <ReauthDialog
            opened={reauthOpen}
            onSuccess={() => setReauthOpen(false)}
            onCancel={() => {
              onReauthCancel();
              setReauthOpen(false);
            }}
          />
          {warning !== 'none' ? <SessionExpiryWarning session={sessionFor(warning)} /> : null}
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>
  );
}

function setup(opts: { page?: boolean; reauth?: boolean; warning?: WarningKind }) {
  const onReauthCancel = vi.fn();
  render(
    <Harness
      page={opts.page ?? false}
      reauth={opts.reauth ?? false}
      warning={opts.warning ?? 'none'}
      onReauthCancel={onReauthCancel}
    />,
  );
  return { onReauthCancel, user: userEvent.setup() };
}

const page = () => screen.queryByRole('dialog', { name: pageTitle });
const reauth = () => screen.queryByRole('alertdialog', { name: reauthTitle });
const absolute = () => screen.queryByRole('alertdialog', { name: absoluteTitle });
const idle = () => screen.queryByRole('alertdialog', { name: idleTitle });

/** 閉じる遷移（本番と同じ）が終わるまで待つ */
async function gone(find: () => HTMLElement | null) {
  await waitFor(() => expect(find()).toBeNull());
}

/** 何も閉じないことを確かめるため、遷移の時間（150ms）より長く待つ */
const settle = () => new Promise((r) => setTimeout(r, 400));

beforeEach(() => {
  resetActivity();
  stubApi({});
});
afterEach(() => vi.unstubAllGlobals());

describe('RVF-016 重なったときの Esc（設計 5.12.2）', { timeout: 30_000 }, () => {
  it('1・2 ふつう＋再認証：Esc 1 回で再認証だけ閉じ（onCancel 1 回）、入力は残る。もう 1 回でふつうが閉じる', async () => {
    const { user, onReauthCancel } = setup({ page: true, reauth: true });
    await screen.findByRole('alertdialog', { name: reauthTitle });
    await waitFor(() => expect(screen.getByLabelText('確認コード（必須）')).toHaveFocus());
    await user.keyboard('{Escape}');
    await gone(reauth);
    await settle();
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
    expect(within(page()!).getByLabelText('入力')).toHaveValue('入力中の値');
    await user.keyboard('{Escape}');
    await gone(page);
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
  });

  it('3 再認証＋絶対期限の予告：Esc 1 回で予告だけ閉じ（再認証の onCancel は呼ばない）、もう 1 回で再認証が閉じる', async () => {
    const { user, onReauthCancel } = setup({ reauth: true, warning: 'absolute' });
    await screen.findByRole('alertdialog', { name: absoluteTitle });
    await user.keyboard('{Escape}');
    await gone(absolute);
    await settle();
    expect(reauth()).not.toBeNull();
    expect(onReauthCancel).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await gone(reauth);
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
  });

  it('4 ふつう＋絶対期限の予告：Esc 1 回で予告だけ閉じ、ふつうは開いたまま', async () => {
    const { user } = setup({ page: true, warning: 'absolute' });
    await screen.findByRole('alertdialog', { name: absoluteTitle });
    await user.keyboard('{Escape}');
    await gone(absolute);
    await settle();
    expect(within(page()!).getByLabelText('入力')).toHaveValue('入力中の値');
  });

  it.each([
    ['再認証', { reauth: true, page: undefined as boolean | undefined }],
    ['ふつう', { page: true, reauth: undefined as boolean | undefined }],
  ])(
    '5 %s＋無操作の予告：Esc を何回押しても閉じない。［続ける］で予告だけ閉じ、背面は残る',
    async (_name, opts) => {
      stubApi({ 'GET /auth/session': () => makeSession('admin') });
      const { user, onReauthCancel } = setup({ ...opts, warning: 'idle' });
      await screen.findByRole('alertdialog', { name: idleTitle });
      for (let i = 0; i < 3; i++) await user.keyboard('{Escape}');
      await settle();
      expect(idle()).not.toBeNull();
      expect(onReauthCancel).not.toHaveBeenCalled();
      expect(opts.reauth ? reauth() : page()).not.toBeNull();
      await user.click(within(idle()!).getByRole('button', { name: messages.auth.expiry.keep }));
      await gone(idle);
      expect(opts.reauth ? reauth() : page()).not.toBeNull();
      expect(onReauthCancel).not.toHaveBeenCalled();
    },
  );

  it('6 ふつう＋再認証＋絶対期限の予告：Esc 3 回で 予告 → 再認証 → ふつう の順に 1 つずつ閉じる', async () => {
    const { user, onReauthCancel } = setup({ page: true, reauth: true, warning: 'absolute' });
    await screen.findByRole('alertdialog', { name: absoluteTitle });
    await user.keyboard('{Escape}');
    await gone(absolute);
    await settle();
    expect(reauth()).not.toBeNull();
    expect(page()).not.toBeNull();
    expect(onReauthCancel).not.toHaveBeenCalled();
    await user.keyboard('{Escape}');
    await gone(reauth);
    await settle();
    expect(page()).not.toBeNull();
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    await gone(page);
  });

  it('7 ダイアログが 1 つだけのとき：Esc で閉じる', async () => {
    const { user } = setup({ page: true });
    await screen.findByRole('dialog', { name: pageTitle });
    await user.keyboard('{Escape}');
    await gone(page);
  });
});
