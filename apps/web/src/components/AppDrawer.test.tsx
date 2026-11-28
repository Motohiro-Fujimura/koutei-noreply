import { MantineProvider } from '@mantine/core';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppDrawer } from './AppDrawer';
import { AppModal } from './AppModal';

/**
 * RVF-024（設計 5.12.1・5.12.2）：Drawer は、ふつうのダイアログと同じ段で Esc の仕組みに入る。
 * 本番と同じ共有のポータルで描く（env を 'test' にしない）。
 */
function Harness({ onDrawerClose }: { onDrawerClose: () => void }) {
  const [drawer, setDrawer] = useState(true);
  const [confirm, setConfirm] = useState(false);
  return (
    <MantineProvider>
      <AppDrawer
        opened={drawer}
        onClose={() => {
          onDrawerClose();
          setDrawer(false);
        }}
        title="詳細の枠"
      >
        <button type="button" onClick={() => setConfirm(true)}>
          削除
        </button>
      </AppDrawer>
      <AppModal opened={confirm} onClose={() => setConfirm(false)} title="削除の確認">
        本文
      </AppModal>
    </MantineProvider>
  );
}

describe('AppDrawer の Esc（RVF-024）', () => {
  it('Drawer の上に確認が開いているとき、Esc 1 回で確認だけが閉じ、2 回目で Drawer が閉じる', async () => {
    const u = userEvent.setup();
    const onDrawerClose = vi.fn();
    render(<Harness onDrawerClose={onDrawerClose} />);
    await u.click(await screen.findByRole('button', { name: '削除' }));
    await screen.findByRole('dialog', { name: '削除の確認' });

    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '削除の確認' })).toBeNull());
    // 閉じる動き（遷移）の間は DOM に残るので、onClose が呼ばれていないことで確かめる
    expect(onDrawerClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '詳細の枠' })).toBeInTheDocument();

    await u.keyboard('{Escape}');
    await waitFor(() => expect(onDrawerClose).toHaveBeenCalledTimes(1));
  });
});
