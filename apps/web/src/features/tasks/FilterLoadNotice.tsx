import { Alert, Button, Group } from '@mantine/core';
import { messages } from '../../messages';

/** 絞り込みの検査に使う一覧が取れなかったとき、URL の条件を外して表示していることを知らせる（RV3-021） */
export function FilterLoadNotice({ failed, onRetry }: { failed: string[]; onRetry: () => void }) {
  if (failed.length === 0) return null;
  return (
    <Alert color="yellow" mb="sm" role="status">
      <Group gap="sm" align="center">
        <span>{messages.tasks.filter.loadFailed(failed.join('・'))}</span>
        <Button size="compact-sm" variant="default" onClick={onRetry}>
          {messages.common.reload}
        </Button>
      </Group>
    </Alert>
  );
}
