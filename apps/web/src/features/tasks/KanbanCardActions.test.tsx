import { MantineProvider } from '@mantine/core';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { theme } from '../../theme';
import { CardButton, CardMoreMenu } from './KanbanCardActions';

afterEach(cleanup);

function wrap(ui: React.ReactNode) {
  return render(
    <MantineProvider theme={theme} env="test">
      {ui}
    </MantineProvider>,
  );
}

describe('かんばんのカードの操作（BUG-008 K2）', () => {
  it('CardButton は普通の button で、名前・無効・クリックが効く', async () => {
    const onClick = vi.fn();
    wrap(
      <>
        <CardButton variant="default" large={false} aria-label="進める" onClick={onClick}>
          ▶
        </CardButton>
        <CardButton variant="subtle" large aria-label="止める" disabled onClick={onClick}>
          x
        </CardButton>
      </>,
    );
    const u = userEvent.setup();
    await u.click(screen.getByRole('button', { name: '進める' }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '止める' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '進める' })).toHaveAttribute('type', 'button');
  });

  it('⋮ は押すまで menu を作らず、キーボードで開いて選べ、閉じると焦点がボタンへ戻る', async () => {
    const pick = vi.fn();
    const getItems = vi.fn(() => [
      { label: '先頭へ', onClick: pick },
      { label: '下へ', disabled: true, onClick: vi.fn() },
    ]);
    const onOpen = vi.fn();
    wrap(
      <CardMoreMenu
        ariaLabel="操作"
        large={false}
        disabled={false}
        items={getItems}
        onMenuOpenChange={onOpen}
      />,
    );
    const u = userEvent.setup();
    expect(getItems).not.toHaveBeenCalled();
    expect(screen.queryByRole('menuitem')).toBeNull();

    screen.getByRole('button', { name: '操作' }).focus();
    await u.keyboard('{Enter}');
    expect(await screen.findByRole('menuitem', { name: '先頭へ' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: '下へ' })).toBeDisabled();

    expect(onOpen).toHaveBeenLastCalledWith(true);
    await u.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
    expect(onOpen).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole('button', { name: '操作' })).toHaveFocus();

    await u.click(screen.getByRole('button', { name: '操作' }));
    await u.click(await screen.findByRole('menuitem', { name: '先頭へ' }));
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('無効のときは開かない', async () => {
    wrap(<CardMoreMenu ariaLabel="操作" large disabled items={() => []} />);
    await userEvent.setup().click(screen.getByRole('button', { name: '操作' }));
    expect(screen.queryByRole('menuitem')).toBeNull();
  });
});
