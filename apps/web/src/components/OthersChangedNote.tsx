import { Text } from '@mantine/core';
import { messages } from '../messages';

const MAX = 60;

/**
 * 競合の［閉じる］のあと、利用者が変えた項目を他の人も変えていたときの注意（RV2-001 の続き）。
 * 色だけに頼らず、記号（⚠）と文で示す。最新の値は先頭の一部だけを出す。
 */
export function OthersChangedNote({ latest, id }: { latest: string; id?: string }) {
  const chars = [...latest.replace(/\s+/g, ' ')];
  const shown = chars.length > MAX ? `${chars.slice(0, MAX).join('')}…` : chars.join('');
  return (
    <Text size="sm" fw={700} mt={4} mb="xs" id={id} role="status">
      <span aria-hidden="true">⚠ </span>
      <bdi>{messages.common.othersChanged(shown === '' ? '（空）' : shown)}</bdi>
    </Text>
  );
}
