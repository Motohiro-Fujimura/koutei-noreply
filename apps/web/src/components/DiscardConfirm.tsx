import { Text } from '@mantine/core';
import { messages } from '../messages';
import { ConfirmDialog } from './ConfirmDialog';

/** 入力の破棄の確認（設計 6.2）：「入力中の内容は保存されていません。破棄しますか？［破棄する］［編集に戻る］」 */
export function DiscardConfirm({
  opened,
  onDiscard,
  onBack,
}: {
  opened: boolean;
  onDiscard: () => void;
  onBack: () => void;
}) {
  const m = messages.common.discard;
  return (
    <ConfirmDialog
      opened={opened}
      title={m.title}
      runLabel={m.run}
      busyLabel={m.busy}
      danger
      cancelLabel={m.back}
      onRun={onDiscard}
      onCancel={onBack}
    >
      <Text>{m.body}</Text>
    </ConfirmDialog>
  );
}
