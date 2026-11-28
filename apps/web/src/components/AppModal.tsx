import { Modal, type ModalProps } from '@mantine/core';
import { useDialogEscape } from '../lib/dialogStack';
import { Z_DIALOG } from '../lib/layers';

/**
 * このアプリのダイアログ（Mantine の Modal）。使い方は Modal と同じで、Esc を最前面の 1 つだけが受ける
 * （設計 5.12.2。RVF-016）。重ねて出すものは `zIndex` に layers.ts の段を渡す。
 * Modal を直接使わず、必ずこれを使う（背面のダイアログまで Esc で一緒に閉じるのを防ぐ）。
 */
export function AppModal({ opened, closeOnEscape = true, zIndex, ...rest }: ModalProps) {
  const layer = typeof zIndex === 'number' ? zIndex : Z_DIALOG;
  const isTopmost = useDialogEscape(opened, layer);
  return (
    <Modal
      opened={opened}
      closeOnEscape={closeOnEscape && isTopmost}
      {...(zIndex !== undefined ? { zIndex } : {})}
      {...rest}
    />
  );
}
