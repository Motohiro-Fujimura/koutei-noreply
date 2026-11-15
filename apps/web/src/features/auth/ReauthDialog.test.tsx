import { MantineProvider } from '@mantine/core';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/problem';
import { messages } from '../../messages';
import { enter, jsonResponse, problemResponse, stubApi } from '../../test/helpers';
import { isReauthCancelled, useReauth } from './ReauthDialog';

const m = messages.auth.reauth;

function reauthRequired(): ApiError {
  return new ApiError({ status: 403, code: 'REAUTH_REQUIRED', title: 'x' });
}

type Run = ReturnType<typeof useReauth>['run'];

/** useReauth の run を外へ取り出す入れ物 */
function renderHook() {
  const box: { run: Run | null } = { run: null };
  function Harness() {
    const { run, dialog } = useReauth();
    box.run = run;
    return <>{dialog}</>;
  }
  render(
    <MantineProvider env="test">
      <Harness />
    </MantineProvider>,
  );
  return {
    run: <T,>(action: () => Promise<T>) => box.run!(action),
  };
}

async function submitCode(u: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('alertdialog', { name: m.title });
  await enter(u, screen.getByLabelText('確認コード（必須）'), '123456');
  await u.click(screen.getByRole('button', { name: m.submit }));
  return dialog;
}

afterEach(() => vi.unstubAllGlobals());

describe('useReauth', () => {
  it('REAUTH_REQUIRED 以外のエラーはそのまま投げ、ダイアログを出さない（action は1回）', async () => {
    const { run } = renderHook();
    const action = vi.fn(async () => {
      throw new ApiError({ status: 409, code: 'VERSION_CONFLICT', title: 'x' });
    });
    await expect(run(action)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(action).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('再認証に成功したら action を1回だけ送り直す（計2回）', async () => {
    stubApi({ 'POST /auth/reauth': () => ({ reauthExpiresAt: '2026-11-15T10:05:00+09:00' }) });
    const u = userEvent.setup();
    const { run } = renderHook();
    const action = vi.fn().mockRejectedValueOnce(reauthRequired()).mockResolvedValueOnce('done');
    const promise = run(action);
    await submitCode(u);
    await expect(promise).resolves.toBe('done');
    expect(action).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('(a) 送り直しでも REAUTH_REQUIRED：ループせず、そのエラーを投げる（action は最大2回・ダイアログは1度）', async () => {
    const api = stubApi({
      'POST /auth/reauth': () => ({ reauthExpiresAt: '2026-11-15T10:05:00+09:00' }),
    });
    const u = userEvent.setup();
    const { run } = renderHook();
    const action = vi.fn(async () => {
      throw reauthRequired();
    });
    const promise = run(action);
    const settled = promise.then(
      () => 'resolved',
      (e: unknown) => e,
    );
    await submitCode(u);
    const error = await settled;
    expect(error).toMatchObject({ code: 'REAUTH_REQUIRED' });
    expect(action).toHaveBeenCalledTimes(2);
    expect(api.calls('POST', '/auth/reauth')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('やめると ReauthCancelled を投げ、action は送り直されない', async () => {
    const u = userEvent.setup();
    const { run } = renderHook();
    const action = vi.fn().mockRejectedValue(reauthRequired());
    const promise = run(action);
    const settled = promise.then(
      () => null,
      (e: unknown) => e,
    );
    await screen.findByRole('alertdialog', { name: m.title });
    await u.click(screen.getByRole('button', { name: m.cancel }));
    expect(isReauthCancelled(await settled)).toBe(true);
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('(b) 再認証で ACCOUNT_LOCKED：ダイアログに文言を出し、閉じない', async () => {
    stubApi({ 'POST /auth/reauth': () => problemResponse(401, 'ACCOUNT_LOCKED') });
    const u = userEvent.setup();
    const { run } = renderHook();
    const action = vi.fn().mockRejectedValue(reauthRequired());
    void run(action).catch(() => undefined);
    const dialog = await submitCode(u);
    expect(await screen.findByText(m.locked)).toBeInTheDocument();
    expect(dialog).toBeInTheDocument();
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('RV1-016(a) 再認証の待ちの間の2つ目の run は、同じ再認証の完了を待つ（決着しないまま残さない）', async () => {
    const api = stubApi({
      'POST /auth/reauth': () => jsonResponse({ reauthExpiresAt: '2026-11-15T10:05:00+09:00' }),
    });
    const u = userEvent.setup();
    const { run } = renderHook();
    const a = vi.fn().mockRejectedValueOnce(reauthRequired()).mockResolvedValueOnce('A');
    const b = vi.fn().mockRejectedValueOnce(reauthRequired()).mockResolvedValueOnce('B');
    let pa!: Promise<unknown>;
    let pb!: Promise<unknown>;
    await act(async () => {
      pa = run(a);
      pb = run(b);
      await Promise.resolve();
    });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1); // ダイアログは1つ
    await submitCode(u);
    await expect(Promise.all([pa, pb])).resolves.toEqual(['A', 'B']);
    expect(api.calls('POST', '/auth/reauth')).toHaveLength(1);
    expect(a).toHaveBeenCalledTimes(2);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('RV1-016(a) 待ちの間の2つ目の run も、やめると一緒に拒否される', async () => {
    const u = userEvent.setup();
    const { run } = renderHook();
    const a = vi.fn().mockRejectedValue(reauthRequired());
    const b = vi.fn().mockRejectedValue(reauthRequired());
    let pa!: Promise<unknown>;
    let pb!: Promise<unknown>;
    await act(async () => {
      pa = run(a).catch((e: unknown) => e);
      pb = run(b).catch((e: unknown) => e);
      await Promise.resolve();
    });
    await screen.findByRole('alertdialog', { name: m.title });
    await u.click(screen.getByRole('button', { name: m.cancel }));
    const [ea, eb] = await Promise.all([pa, pb]);
    expect(isReauthCancelled(ea)).toBe(true);
    expect(isReauthCancelled(eb)).toBe(true);
  });
});
