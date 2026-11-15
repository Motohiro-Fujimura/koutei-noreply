import { Alert, Group, Text } from '@mantine/core';
import type { ReactNode } from 'react';
import { messages } from '../messages';
import type { ErrorText } from '../lib/apiMessage';
import { CopyButton } from './CopyButton';

/**
 * フォーム上部（またはダイアログ内）の通知。誤りは role="alert"、案内は role="status"。
 * 色だけにせず、見出し語（「エラー」「お知らせ」）を付ける。
 */
export function FormAlert({
  tone,
  error,
  children,
  id,
}: {
  tone: 'error' | 'info';
  error?: ErrorText | null | undefined;
  children?: ReactNode;
  id?: string;
}) {
  const content = error?.message ?? children;
  if (!content) return null;
  return (
    <Alert
      id={id}
      color={tone === 'error' ? 'red' : 'blue'}
      role={tone === 'error' ? 'alert' : 'status'}
      title={tone === 'error' ? 'エラー' : 'お知らせ'}
      mb="md"
    >
      <Text size="sm">{content}</Text>
      {error?.requestId ? (
        <Group gap="sm" mt="xs">
          <Text size="sm" component="span">
            {messages.auth.api.requestId}：<code className="request-id">{error.requestId}</code>
          </Text>
          <CopyButton value={error.requestId} />
        </Group>
      ) : null}
    </Alert>
  );
}
