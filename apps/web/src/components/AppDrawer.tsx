import { Drawer, type DrawerProps } from '@mantine/core';
import { useDialogEscape } from '../lib/dialogStack';
import { Z_DIALOG } from '../lib/layers';

/**
 * このアプリの Drawer（Mantine の Drawer）。使い方は Drawer と同じで、ふつうのダイアログと同じ段
 * （Z_DIALOG）として dialogStack に登録し、Esc を最前面の 1 つだけが受ける（設計 5.12.1・5.12.2。RVF-024）。
 * 同じ段では後から開いたものが最前面になるので、Drawer の上に開いた確認が先に閉じる。
 * Drawer を直接使わず、必ずこれを使う。
 */
export function AppDrawer({ opened, closeOnEscape = true, zIndex, ...rest }: DrawerProps) {
  const layer = typeof zIndex === 'number' ? zIndex : Z_DIALOG;
  const isTopmost = useDialogEscape(opened, layer);
  return (
    <Drawer
      opened={opened}
      closeOnEscape={closeOnEscape && isTopmost}
      {...(zIndex !== undefined ? { zIndex } : {})}
      {...rest}
    />
  );
}
