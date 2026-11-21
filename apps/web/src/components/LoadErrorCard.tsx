import { Button, Skeleton, Text } from '@mantine/core';
import { isApiError } from '../api/problem';
import { messages } from '../messages';
import { CopyButton } from './CopyButton';

/**
 * 取得失敗の表示（設計 6.1）。該当の領域を置き換えるカード。要求 ID を小さく（コピーできる）示す。
 * 通信できなかった場合は、入力が残っている旨の通信の文言にする。
 * 回数制限（429）のときは、待ってから押し直す案内にする（要求 ID は 5xx のときだけ意味があるが、あれば出す）。
 */
export function LoadErrorCard({
  message,
  error,
  onRetry,
}: {
  message: string;
  error: unknown;
  onRetry: () => void;
}) {
  const requestId = isApiError(error) ? error.requestId : undefined;
  const rateLimited = isApiError(error) && error.status === 429;
  return (
    <div className="error-card" role="alert">
      <Text>{rateLimited ? messages.error.rateLimited : message}</Text>
      {requestId ? (
        <Text size="sm" component="div">
          {messages.error.requestId}：<code className="request-id">{requestId}</code>{' '}
          <CopyButton value={requestId} />
        </Text>
      ) : null}
      <Button mt="sm" variant="default" onClick={onRetry}>
        {messages.common.reload}
      </Button>
    </div>
  );
}

/** 読み込み中の骨組み（設計 6.1）。読み上げ用の名札を常に付ける。 */
export function LoadingRows({ label, rows = 4 }: { label: string; rows?: number }) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} height={36} mb="xs" />
      ))}
    </div>
  );
}
