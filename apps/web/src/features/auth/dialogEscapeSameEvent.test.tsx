import { MantineProvider } from '@mantine/core';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModal } from '../../components/AppModal';
import { useDiscardClose } from '../../hooks/useDiscardGuard';
import { messages } from '../../messages';
import { ReauthDialog } from './ReauthDialog';

/**
 * BUG-010（RVF-030。設計 5.12.2 受入条件 1・5.13）：1 回の Esc が、途中で最前面が入れ替わっても、
 * 次の段のダイアログに届かないこと。
 *
 * 実ブラウザは、利用者の入力のイベントで window のリスナーを 1 つ呼ぶたびにマイクロタスクを処理する
 * （JS のスタックが空になるため）。React は離散のイベントの更新をそのマイクロタスクで描画し、effect も
 * 続けて流すので、前面のリスナーが閉じた直後に背面が最前面に変わり、背面のリスナーが同じ Esc を受ける。
 * jsdom の user-event は `dispatchEvent`（JS から呼ぶ）で送るので、リスナーの間にマイクロタスクが走らず、
 * そのままでは起きない。そこで、Mantine が window に付ける keydown のリスナーを包み、各リスナーの後に
 * `flushSync` で React の同期の更新を流す（実ブラウザのチェックポイントのうち、React の分を再現する）。
 * Promise の続き（送信中の解除など）は再現できないので、その分は E2E（tc202）で見る。
 *
 * 再認証は画面を開いた時点で設置されるので（Scr14・SCR-13 の useReauth）、そのリスナーは後から開いた
 * ダイアログより先に呼ばれる。この順のときに起きる。
 */
const reauthTitle = messages.auth.reauth.title;
const pageTitle = 'あとから開いたダイアログ';

type Listener = EventListenerOrEventListenerObject;
const wrapped = new WeakMap<Listener, EventListener>();
const realAdd = window.addEventListener.bind(window);
const realRemove = window.removeEventListener.bind(window);

function wrap(listener: Listener): EventListener {
  let w = wrapped.get(listener);
  if (!w) {
    w = (event: Event) => {
      if (typeof listener === 'function') listener.call(window, event);
      else listener.handleEvent(event);
      // 実ブラウザのリスナーの間のマイクロタスク（React の同期の更新と effect）を、ここで流す
      flushSync(() => undefined);
    };
    wrapped.set(listener, w);
  }
  return w;
}

beforeEach(() => {
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: Listener | null, options?: boolean | AddEventListenerOptions) => {
      if (type === 'keydown' && listener) realAdd(type, wrap(listener), options);
      else if (listener) realAdd(type, listener, options);
    },
  );
  vi.spyOn(window, 'removeEventListener').mockImplementation(
    (type: string, listener: Listener | null, options?: boolean | EventListenerOptions) => {
      if (type === 'keydown' && listener) realRemove(type, wrap(listener), options);
      else if (listener) realRemove(type, listener, options);
    },
  );
});
afterEach(() => {
  // 先に画面を外す（外すときの removeEventListener は、まだ包んだ版を外す差し替えのまま呼ばれる）。
  // 先に restoreAllMocks すると、包んだリスナーが window に残る（RVF-035）
  cleanup();
  vi.restoreAllMocks();
});

function Harness({
  dirty,
  onPageClose,
  onRequestClose,
  onReauthCancel,
}: {
  dirty: boolean;
  onPageClose: () => void;
  onRequestClose: () => void;
  onReauthCancel: () => void;
}) {
  const [pageOpen, setPageOpen] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(false);
  const close = () => {
    onPageClose();
    setPageOpen(false);
  };
  const { requestClose, discardDialog } = useDiscardClose(dirty, close);
  return (
    <MantineProvider>
      <button type="button" onClick={() => setPageOpen(true)}>
        開く
      </button>
      {pageOpen ? (
        <>
          <AppModal
            opened
            onClose={() => {
              onRequestClose();
              requestClose();
            }}
            title={pageTitle}
            centered
          >
            <input aria-label="入力" defaultValue="入力中の値" />
            <button type="button" onClick={() => setReauthOpen(true)}>
              送る
            </button>
          </AppModal>
          {discardDialog}
        </>
      ) : null}
      {/* 画面を開いた時点で設置される（useReauth と同じ）。リスナーは上のダイアログより先に付く */}
      <ReauthDialog
        opened={reauthOpen}
        onSuccess={() => setReauthOpen(false)}
        onCancel={() => {
          onReauthCancel();
          setReauthOpen(false);
        }}
      />
    </MantineProvider>
  );
}

function setup(dirty: boolean) {
  const onPageClose = vi.fn();
  const onRequestClose = vi.fn();
  const onReauthCancel = vi.fn();
  render(
    <Harness
      dirty={dirty}
      onPageClose={onPageClose}
      onRequestClose={onRequestClose}
      onReauthCancel={onReauthCancel}
    />,
  );
  return { onPageClose, onRequestClose, onReauthCancel, user: userEvent.setup() };
}

const page = () => screen.queryByRole('dialog', { name: pageTitle });
const reauth = () => screen.queryByRole('alertdialog', { name: reauthTitle });
const discard = () => screen.queryByRole('alertdialog', { name: messages.common.discard.title });
const settle = () => new Promise((r) => setTimeout(r, 400));

async function openBoth(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '開く' }));
  await screen.findByRole('dialog', { name: pageTitle });
  await user.click(screen.getByRole('button', { name: '送る' }));
  await screen.findByRole('alertdialog', { name: reauthTitle });
  await waitFor(() => expect(screen.getByLabelText('確認コード（必須）')).toHaveFocus());
}

describe('BUG-010 1 回の Esc は最前面の 1 つだけに届く（リスナーの間で描画が進んでも）', () => {
  it('再認証（先に設置）が後から開いたダイアログの上：Esc 1 回で再認証だけ閉じ、背面の onClose は呼ばれない', async () => {
    const { user, onPageClose, onRequestClose, onReauthCancel } = setup(false);
    await openBoth(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(reauth()).toBeNull());
    await settle();
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
    expect(onRequestClose).not.toHaveBeenCalled();
    expect(onPageClose).not.toHaveBeenCalled();
    expect(within(page()!).getByLabelText('入力')).toHaveValue('入力中の値');
    // 次の Esc は、次の最前面（背面のダイアログ）に届く
    await user.keyboard('{Escape}');
    await waitFor(() => expect(page()).toBeNull());
    expect(onPageClose).toHaveBeenCalledTimes(1);
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
  });

  it('入力ありの背面：同じ Esc で破棄の確認を開かない（開いても同じ Esc で閉じて見えなくなる、を含めて防ぐ）', async () => {
    const { user, onPageClose, onRequestClose, onReauthCancel } = setup(true);
    await openBoth(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(reauth()).toBeNull());
    await settle();
    expect(onReauthCancel).toHaveBeenCalledTimes(1);
    expect(onRequestClose).not.toHaveBeenCalled();
    expect(discard()).toBeNull();
    expect(onPageClose).not.toHaveBeenCalled();
    // 次の Esc で破棄の確認が出て、その次の Esc は破棄の確認だけを閉じる（背面は残る）
    await user.keyboard('{Escape}');
    await screen.findByRole('alertdialog', { name: messages.common.discard.title });
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(discard()).toBeNull());
    await settle();
    expect(page()).not.toBeNull();
    expect(onRequestClose).toHaveBeenCalledTimes(1);
    expect(onPageClose).not.toHaveBeenCalled();
  });
});
