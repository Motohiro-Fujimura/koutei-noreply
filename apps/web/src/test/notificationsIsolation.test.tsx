import { notifications, notificationsStore } from '@mantine/notifications';
import { act, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeSession, renderApp, stubApi } from './helpers';

/**
 * 試験の間で通知が持ち越されないこと（BUG-014）。
 * 通知は @mantine/notifications のモジュールに1つのストアに入り、cleanup() で画面を外しても残る。
 * 残ると次の試験で描き直され（autoClose の 4 秒は描き直しのたびに数え直す）、同じ文言の通知や
 * role="alert" が重なって getBy・findBy が「複数見つかった」で落ちる。
 * vitest.setup.ts が試験の前後でストアを空にする。2 件目は 1 件目の後に動く（ファイル内は順に実行）。
 */
const TEXT = '持ち越しの確認用の通知（BUG-014）';

afterEach(() => vi.unstubAllGlobals());

describe('通知の持ち越し（BUG-014）', () => {
  it('1件目：通知を出したまま、閉じずに終える', async () => {
    stubApi({ 'GET /auth/session': () => makeSession('admin') });
    renderApp('/');
    act(() => {
      notifications.show({ message: TEXT, color: 'green' });
    });
    expect(await screen.findByText(TEXT)).toBeInTheDocument();
    // autoClose（4 秒）より前に試験が終わる、という CI での状況を作る
  });

  it('2件目：前の試験の通知がストアにも画面にも残っていない', async () => {
    const state = notificationsStore.getState();
    expect([...state.notifications, ...state.queue]).toHaveLength(0);

    stubApi({ 'GET /auth/session': () => makeSession('admin') });
    renderApp('/');
    expect(screen.queryByText(TEXT)).not.toBeInTheDocument();
  });
});
