import { MantineProvider } from '@mantine/core';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLastActivityAt, noteServerActivity, resetActivity } from '../../api/activity';
import { getCsrfToken, setCsrfToken } from '../../api/csrf';
import { createQueryClient } from '../../api/queryClient';
import { messages } from '../../messages';
import { makeSession, problemResponse, stubApi } from '../../test/helpers';
import { ACTIVITY_THROTTLE_MS, SessionExpiryWarning, idleDeadline } from './SessionExpiryWarning';

const m = messages.auth.expiry;
const MIN = 60_000;
const START = new Date('2026-11-15T10:00:00+09:00').getTime();

function sessionWith(idleInMin: number, absoluteInMin = 600) {
  const s = makeSession('member');
  s.idleExpiresAt = new Date(START + idleInMin * MIN).toISOString();
  s.absoluteExpiresAt = new Date(START + absoluteInMin * MIN).toISOString();
  return s;
}

/** ログイン画面の代わり：案内と戻り先を表に出す */
function LoginProbe() {
  const location = useLocation();
  const notice = (location.state as { notice?: string } | null)?.notice ?? '';
  return (
    <p data-testid="login">
      {location.pathname}|{location.search}|{notice}
    </p>
  );
}

/** 業務の画面の代わり：キャッシュにデータを持つ（期限が来たら消えるはず） */
function BusinessData() {
  useQuery({
    queryKey: ['tasks'],
    queryFn: async () => ({ items: ['業務データ'] }),
    initialData: { items: ['業務データ'] },
    staleTime: Infinity,
    gcTime: Infinity,
  });
  return null;
}

function mount(session = sessionWith(60), entry = '/tasks?status=open') {
  const client = createQueryClient();
  return {
    client,
    ...render(
      <MantineProvider env="test">
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route path="/login" element={<LoginProbe />} />
              <Route
                path="*"
                element={
                  <>
                    <BusinessData />
                    <SessionExpiryWarning session={session} />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </MantineProvider>,
    ),
  };
}

async function advance(minutes: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(minutes * MIN);
  });
}

/** 偽のタイマーの下では userEvent が止まるため、クリックは fireEvent で行い、非同期の処理を進める */
async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
    await vi.advanceTimersByTimeAsync(50);
  });
}

beforeEach(() => {
  resetActivity();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('ログイン期限の予告（設計 5.8）', () => {
  it('期限の5分前までは出さず、5分前になったら［続ける］［ログアウト］の確認を出す', async () => {
    mount(sessionWith(60));
    await advance(54);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await advance(1.5);
    const dialog = screen.getByRole('alertdialog', { name: m.idleTitle });
    expect(dialog).toHaveTextContent(m.idleBody);
    expect(screen.getByRole('button', { name: m.keep })).toHaveAttribute('data-autofocus'); // 最初の焦点は［続ける］
    expect(screen.getByRole('button', { name: m.logout })).toBeInTheDocument();
  });

  it('［続ける］：GET /auth/session（操作に数える）で延長し、予告を閉じる', async () => {
    const api = stubApi({
      'GET /auth/session': () => {
        const next = sessionWith(60);
        next.idleExpiresAt = new Date(Date.now() + 60 * MIN).toISOString();
        return next;
      },
    });
    mount(sessionWith(60));
    await advance(56);
    await click(m.keep);
    expect(api.calls('GET', '/auth/session')).toHaveLength(1);
    await advance(0.1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('［続ける］の失敗：予告は残し、文言を出す', async () => {
    stubApi({ 'GET /auth/session': () => problemResponse(500, 'INTERNAL_ERROR') });
    mount(sessionWith(60));
    await advance(56);
    await click(m.keep);
    expect(screen.getByRole('alert')).toHaveTextContent(m.keepFailed);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('［ログアウト］：POST /auth/logout を呼ぶ', async () => {
    const api = stubApi({ 'POST /auth/logout': () => new Response(null, { status: 204 }) });
    mount(sessionWith(60));
    await advance(56);
    await click(m.logout);
    expect(api.calls('POST', '/auth/logout')).toHaveLength(1);
  });

  it('他の操作（API 成功）で期限が延びていれば、予告を出さない', async () => {
    mount(sessionWith(60));
    await advance(50);
    act(() => noteServerActivity('/tasks')); // 操作に数えられる要求
    await advance(10);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('GET /sync は操作に数えない（期限を延ばさない）', async () => {
    mount(sessionWith(60));
    await advance(50);
    act(() => noteServerActivity('/sync'));
    await advance(6);
    expect(screen.getByRole('alertdialog', { name: m.idleTitle })).toBeInTheDocument();
  });

  it('絶対期限の5分前：続けられない旨と［閉じる］のみ', async () => {
    mount(sessionWith(600, 60));
    await advance(56);
    const dialog = screen.getByRole('alertdialog', { name: m.absoluteTitle });
    expect(dialog).toHaveTextContent(m.absoluteBody);
    expect(screen.queryByRole('button', { name: m.keep })).not.toBeInTheDocument();
    await click(m.close);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('RV1-001 無操作の期限に達したら、状態を捨ててログイン画面へ（案内「無操作」・戻り先つき）', async () => {
    setCsrfToken('csrf-1');
    const { client } = mount(sessionWith(60));
    act(() => noteServerActivity('/tasks', START)); // 操作の記録がある状態
    expect(getLastActivityAt()).not.toBeNull();
    await advance(59); // 予告は出ているが、まだ期限ではない
    expect(screen.getByRole('alertdialog', { name: m.idleTitle })).toBeInTheDocument();
    expect(getCsrfToken()).toBe('csrf-1');
    expect(client.getQueryData(['tasks'])).toBeDefined();

    await advance(1.5); // 期限（60分）を過ぎる
    const probe = screen.getByTestId('login');
    expect(probe).toHaveTextContent('/login|?returnTo=%2Ftasks%3Fstatus%3Dopen|idle');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(getCsrfToken()).toBeNull(); // CSRF トークンを捨てる
    expect(getLastActivityAt()).toBeNull(); // 操作の記録を消す
    expect(client.getQueryData(['tasks'])).toBeUndefined(); // 業務データを消す
  });

  it('RV1-001 絶対期限に達したら、［続ける］の有無にかかわらずログイン画面へ（案内「有効期限切れ」）', async () => {
    setCsrfToken('csrf-1');
    const { client } = mount(sessionWith(600, 60), '/');
    await advance(59);
    expect(screen.getByRole('alertdialog', { name: m.absoluteTitle })).toBeInTheDocument();
    await advance(1.5);
    const probe = screen.getByTestId('login');
    expect(probe).toHaveTextContent('/login||expired'); // 戻り先が / のときは付けない
    expect(getCsrfToken()).toBeNull();
    expect(client.getQueryData(['tasks'])).toBeUndefined();
  });

  it('RV1-001 サーバーは操作の記録を60秒に1回に間引くので、画面は最後の操作から60分より60秒早く期限と見なす', async () => {
    mount(sessionWith(1)); // サーバーの値は1分後（古い）。操作の記録のほうが遅い
    act(() => noteServerActivity('/tasks', START + 30 * MIN));
    await advance(30 + 59); // 操作の時刻＋60分＝START+90分。60秒早めて、START+89分で期限
    expect(screen.queryByTestId('login')).not.toBeInTheDocument();
    await advance(1.2);
    expect(screen.getByTestId('login')).toHaveTextContent('idle');
  });

  it('RV1-001 別の操作で期限が延びていれば（記録が新しければ）、元の期限ではログアウトしない', async () => {
    mount(sessionWith(60));
    await advance(50);
    act(() => noteServerActivity('/tasks'));
    await advance(30); // 元の期限（60分）を過ぎても、操作から30分
    expect(screen.queryByTestId('login')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('idleDeadline：サーバーの値・直近の操作・同期の値のうち最も遅いもの', () => {
    const s = { idleExpiresAt: new Date(START + 10 * MIN).toISOString(), idleTimeoutSeconds: 3600 };
    expect(idleDeadline(s, null, null)).toBe(START + 10 * MIN);
    expect(idleDeadline(s, START + 20 * MIN, null)).toBe(START + 80 * MIN - ACTIVITY_THROTTLE_MS);
    expect(idleDeadline(s, null, START + 99 * MIN)).toBe(START + 99 * MIN);
  });
});
