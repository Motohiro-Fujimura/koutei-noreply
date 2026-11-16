import { MantineProvider } from '@mantine/core';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '../../messages';
import { setPhone } from '../../test/helpers';
import { formatClock, SyncBands, SyncIndicator } from './SyncStatus';
import { nextDelayMs, registerPollNow, resetSyncStatus, updateSyncStatus } from './syncStore';

const m = messages.sync;
// 2026-11-14 10:32:15（日本時間）
const T = Date.parse('2026-11-14T10:32:15+09:00');

function view() {
  return render(
    <MantineProvider env="test">
      <SyncIndicator />
      <SyncBands />
    </MantineProvider>,
  );
}

beforeEach(() => {
  setPhone(false);
  resetSyncStatus();
});
afterEach(() => resetSyncStatus());

describe('最新の取得状況の表示（設計 5.3）', () => {
  it('時刻は日本時間で秒まで', () => {
    expect(formatClock(T)).toBe('10:32:15');
  });

  it('取得できていれば「● 最新 10:32:15」（点だけに頼らず時刻の文字を付ける）。動いていなければ何も出さない', () => {
    view();
    expect(screen.queryByText(/最新/)).not.toBeInTheDocument();
    act(() => updateSyncStatus({ active: true, lastOkAt: T }));
    expect(screen.getByText(m.latest('10:32:15'))).toBeInTheDocument();
  });

  it('スマートフォンでは時刻のみ', () => {
    setPhone(true);
    view();
    act(() => updateSyncStatus({ active: true, lastOkAt: T }));
    expect(screen.getByText('10:32:15')).toBeInTheDocument();
    expect(screen.queryByText(m.latest('10:32:15'))).not.toBeInTheDocument();
  });

  it('取得中は「更新中…」、表に戻った直後は「更新しています…」', () => {
    view();
    act(() => updateSyncStatus({ active: true, lastOkAt: T, phase: 'fetching' }));
    expect(screen.getByText(m.fetching)).toBeInTheDocument();
    act(() => updateSyncStatus({ resuming: true }));
    expect(screen.getByText(m.resuming)).toBeInTheDocument();
  });

  it('失敗が1回なら表示は変えず、2回連続で黄色の帯（最後に取得できた時刻つき）と［今すぐ再取得］', async () => {
    const poll = vi.fn();
    registerPollNow(poll);
    view();
    act(() => updateSyncStatus({ active: true, lastOkAt: T, failures: 1 }));
    expect(screen.queryByText(new RegExp('取得できていません'))).not.toBeInTheDocument();
    act(() => updateSyncStatus({ failures: 2 }));
    expect(
      screen.getByText(new RegExp('取得できていません（最後に取得できたのは 10:32:15）')),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: m.retryNow }));
    expect(poll).toHaveBeenCalledTimes(1);
  });

  it('復帰したら帯を消し、「最新の状態に戻りました」を短く読み上げる', () => {
    view();
    act(() => updateSyncStatus({ active: true, lastOkAt: T, failures: 2 }));
    act(() => updateSyncStatus({ failures: 0, recovered: true, lastOkAt: T + 20_000 }));
    expect(screen.queryByText(new RegExp('取得できていません'))).not.toBeInTheDocument();
    expect(screen.getByText(m.recovered)).toBeInTheDocument();
  });

  it('画面の新しい版があるときは再読み込みを案内する', () => {
    view();
    act(() => updateSyncStatus({ active: true, newBuild: true }));
    expect(screen.getByText(new RegExp(m.newBuild))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.reloadPage })).toBeInTheDocument();
  });

  it('間隔：20秒、失敗のあとは60秒', () => {
    expect(nextDelayMs(0)).toBe(20_000);
    expect(nextDelayMs(1)).toBe(60_000);
    expect(nextDelayMs(5)).toBe(60_000);
  });
});
