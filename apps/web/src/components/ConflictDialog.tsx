import { Alert, Text } from '@mantine/core';
import { formatDateTime } from '../lib/datetime';
import { messages } from '../messages';
import type { ConflictInfo } from '../shared';
import { ConfirmDialog } from './ConfirmDialog';

/**
 * 版の競合（409 VERSION_CONFLICT）のダイアログ（設計 5.4）。
 * 「他の人が先に更新しています」＋最終更新者・日時＋あなたの操作は反映されていない旨＋操作の内容。
 * ［最新を読み込む］が最初の焦点（誤って閉じない）。［閉じる］は入力を残したまま戻る。
 * 画面は入力中の値を消さない（REQ-054）。
 */
export function ConflictDialog({
  conflict,
  what,
  operation,
  keepHint = false,
  onReload,
  onClose,
}: {
  conflict: ConflictInfo | undefined;
  /** 「このプロジェクト」「設定」など、何が更新されたか */
  what: string;
  /** 「状態を『対応済み』から『完了』へ移す」のような、反映されなかった操作 */
  operation: string;
  /** 入力を残して戻れる画面では、その説明を添える */
  keepHint?: boolean;
  onReload: () => void;
  onClose: () => void;
}) {
  const m = messages.common.conflict;
  const deleted = conflict?.deleted === true;
  const who = conflict?.lastUpdatedBy?.displayName;
  const line = deleted
    ? m.deleted(what)
    : who && conflict
      ? m.by(who, formatDateTime(conflict.lastUpdatedAt), what)
      : m.byUnknown(what);
  return (
    <ConfirmDialog
      opened
      title={m.title}
      runLabel={m.reload}
      busyLabel={m.reload}
      cancelLabel={m.keep}
      onRun={onReload}
      onCancel={onClose}
      focusRun
    >
      <Alert color="yellow" title={`⚠ ${line}`} mb="sm">
        <Text size="sm">{m.notApplied}</Text>
        <Text size="sm">{m.operation(operation)}</Text>
      </Alert>
      {keepHint ? <Text size="sm">{m.keepHint}</Text> : null}
    </ConfirmDialog>
  );
}
