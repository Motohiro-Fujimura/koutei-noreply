import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/problem';
import { messages } from '../messages';
import { ErrorBoundary } from './ErrorBoundary';
import { ErrorDisplay, errorKindFromError } from './ErrorDisplay';
import { ACTIVE_NOTICES_KEY } from './NoticeBanner';

function wrap(node: ReactNode, client: QueryClient = new QueryClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MantineProvider env="test">
        <MemoryRouter>{node}</MemoryRouter>
      </MantineProvider>
    </QueryClientProvider>,
  );
}

describe('SCR-E ErrorDisplay', () => {
  it('権限なし：見出し・本文・ダッシュボードへのリンク。h1 に焦点が移り、title に種類が入る', () => {
    wrap(<ErrorDisplay kind="forbidden" />);
    const h1 = screen.getByRole('heading', { level: 1, name: messages.error.forbidden.title });
    expect(h1).toHaveFocus();
    expect(document.title).toContain(messages.error.forbidden.title);
    expect(screen.getByText(messages.error.forbidden.body)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: messages.error.toDashboard })).toHaveAttribute(
      'href',
      '/',
    );
  });

  it('見つかりません：前の画面へ・ダッシュボードへ', () => {
    wrap(<ErrorDisplay kind="notFound" />);
    expect(screen.getByRole('heading', { level: 1, name: '見つかりません' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.error.back })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: messages.error.toDashboard })).toBeInTheDocument();
  });

  it('想定外：要求 ID を表示してコピーできる（内部情報は出さない）', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    wrap(<ErrorDisplay kind="server" requestId="0b7e9a4e-req" />);
    expect(screen.getByText('0b7e9a4e-req')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: messages.error.reload })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: messages.error.copy }));
    expect(writeText).toHaveBeenCalledWith('0b7e9a4e-req');
    expect(await screen.findByText(messages.error.copied)).toBeInTheDocument();
  });

  it('想定外：要求 ID がなければ ID 欄を出さない', () => {
    wrap(<ErrorDisplay kind="server" />);
    expect(screen.queryByText(new RegExp(`${messages.error.requestId}：`))).not.toBeInTheDocument();
  });

  it('保守中：60 秒ごとに自動で再接続し、ボタンでも再接続できる', async () => {
    vi.useFakeTimers();
    try {
      const reconnect = vi.fn();
      wrap(<ErrorDisplay kind="maintenance" onReconnect={reconnect} />);
      expect(screen.getByText(messages.error.reconnectAuto)).toBeInTheDocument();
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(reconnect).toHaveBeenCalledTimes(1);
      act(() => {
        screen.getByRole('button', { name: messages.error.reconnect }).click();
      });
      expect(reconnect).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('保守中の終了予定（設計 7.17）', () => {
    const at = (iso: string) => new Date(iso).getTime();
    const notice = (start: string, end: string) => ({
      id: 'n1',
      body: '保守',
      displayFrom: '2026-11-01T00:00:00+09:00',
      displayUntil: '2026-12-01T00:00:00+09:00',
      maintenanceStart: start,
      maintenanceEnd: end,
    });

    it('停止予定のお知らせがあるときだけ、終了予定の時刻を示す', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(at('2026-11-20T23:00:00+09:00'));
        const client = new QueryClient();
        client.setQueryData(ACTIVE_NOTICES_KEY, {
          items: [notice('2026-11-20T22:00:00+09:00', '2026-11-21T06:00:00+09:00')],
        });
        wrap(<ErrorDisplay kind="maintenance" />, client);
        expect(
          screen.getByText(messages.error.maintenance.bodyWithEnd('11/21（土）6:00')),
        ).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it('お知らせがない・停止予定の範囲外なら、終了時刻は示さない', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(at('2026-11-20T12:00:00+09:00'));
        const client = new QueryClient();
        client.setQueryData(ACTIVE_NOTICES_KEY, {
          items: [notice('2026-11-20T22:00:00+09:00', '2026-11-21T06:00:00+09:00')],
        });
        wrap(<ErrorDisplay kind="maintenance" />, client);
        expect(screen.getByText(messages.error.maintenance.body)).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
      cleanup();
      wrap(<ErrorDisplay kind="maintenance" />);
      expect(screen.getByText(messages.error.maintenance.body)).toBeInTheDocument();
    });
  });

  it('PC 専用の案内', () => {
    wrap(<ErrorDisplay kind="pcOnly" />);
    expect(
      screen.getByRole('heading', { level: 1, name: messages.error.pcOnly.title }),
    ).toBeInTheDocument();
  });

  it('errorKindFromError は状態コードで種類を決める', () => {
    const e = (status: number, code = 'X') => new ApiError({ status, code, title: 't' });
    expect(errorKindFromError(e(403))).toBe('forbidden');
    expect(errorKindFromError(e(404))).toBe('notFound');
    expect(errorKindFromError(e(503))).toBe('maintenance');
    expect(errorKindFromError(e(0, 'NETWORK_ERROR'))).toBe('network');
    expect(errorKindFromError(e(500))).toBe('server');
    expect(errorKindFromError(new Error('boom'))).toBe('server');
  });
});

describe('ErrorBoundary', () => {
  function Boom({ error }: { error: unknown }): never {
    throw error;
  }

  it('描画中の例外を SCR-E で受け、例外の内容は出さない', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    wrap(
      <ErrorBoundary>
        <Boom error={new Error('SELECT * FROM secret_table')} />
      </ErrorBoundary>,
    );
    expect(
      screen.getByRole('heading', { level: 1, name: messages.error.server.title }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/secret_table/)).not.toBeInTheDocument();
  });

  it('ApiError（500）は要求 ID を示す', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    wrap(
      <ErrorBoundary>
        <Boom
          error={
            new ApiError({ status: 500, code: 'INTERNAL_ERROR', title: 't', requestId: 'rid-77' })
          }
        />
      </ErrorBoundary>,
    );
    expect(screen.getByText('rid-77')).toBeInTheDocument();
  });

  it('ApiError（403）は権限なしの表示になる', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    wrap(
      <ErrorBoundary>
        <Boom error={new ApiError({ status: 403, code: 'FORBIDDEN', title: 't' })} />
      </ErrorBoundary>,
    );
    expect(
      screen.getByRole('heading', { level: 1, name: messages.error.forbidden.title }),
    ).toBeInTheDocument();
  });

  it('例外がなければ子をそのまま出す', () => {
    wrap(
      <ErrorBoundary>
        <p>通常の内容</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText('通常の内容')).toBeInTheDocument();
  });
});
