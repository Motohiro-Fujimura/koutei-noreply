import { Button, Group } from '@mantine/core';
import { AppModal } from './AppModal';
import type { ReactNode } from 'react';
import { useAlertDialogRole } from '../hooks/useAlertDialogRole';
import { messages } from '../messages';

/**
 * 確認ダイアログ（設計 5.7）。
 * 見出し（何をするか）／本文（何が起きるか）／［操作名］／［やめる］。最初の焦点は［やめる］。
 * 実行中は両方のボタンを無効にして実行中の文言を出す（二重送信の防止）。
 */
export function ConfirmDialog({
  opened,
  title,
  children,
  runLabel,
  busyLabel,
  busy = false,
  danger = false,
  runDisabled = false,
  focusRun = false,
  cancelLabel = messages.auth.form.cancel,
  onRun,
  onCancel,
  error,
}: {
  opened: boolean;
  title: string;
  children: ReactNode;
  runLabel: string;
  busyLabel: string;
  busy?: boolean;
  danger?: boolean;
  /** 例：匿名化は ID が一致するまで無効 */
  runDisabled?: boolean;
  /** 最初の焦点を［実行］にする（競合のダイアログ：［最新を読み込む］。設計 5.4）。既定は［やめる］ */
  focusRun?: boolean;
  cancelLabel?: string;
  onRun: () => void;
  onCancel: () => void;
  error?: ReactNode;
}) {
  const roleRef = useAlertDialogRole();
  return (
    <AppModal
      opened={opened}
      onClose={busy ? () => undefined : onCancel}
      title={title}
      closeOnClickOutside={false}
      closeOnEscape={!busy}
      withCloseButton={false}
      centered
    >
      <div ref={roleRef}>
        {error}
        {children}
        <Group justify="flex-end" mt="lg" gap="sm">
          <Button
            variant="default"
            {...(focusRun ? {} : { 'data-autofocus': true })}
            disabled={busy}
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          <Button
            color={danger ? 'red' : undefined}
            {...(focusRun ? { 'data-autofocus': true } : {})}
            disabled={busy || runDisabled}
            onClick={onRun}
            loading={busy}
            loaderProps={{ size: 'xs' }}
          >
            {busy ? busyLabel : runLabel}
          </Button>
        </Group>
      </div>
    </AppModal>
  );
}
