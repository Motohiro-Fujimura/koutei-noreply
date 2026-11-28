import { Button, Group, Text } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { CopyButton } from '../../components/CopyButton';
import { formatDateTime } from '../../lib/datetime';
import { groupBy4 } from '../../lib/codes';
import { messages } from '../../messages';
import type { UserWithEnrollmentCode } from '../../shared';

const m = messages.users.result;

/**
 * 結果のダイアログ（設計 7.14）：初期パスワード・登録コードを1度だけ表示する。
 * 閉じたら画面から消す（呼び出し側が状態を捨てる）。誤って閉じないよう、［閉じる］だけで閉じる。
 */
export function ResultDialog({
  user,
  password,
  onClose,
}: {
  user: UserWithEnrollmentCode;
  password?: string | undefined;
  onClose: () => void;
}) {
  const code = user.enrollmentCode;
  return (
    <AppModal
      opened
      onClose={onClose}
      title={`${m.title}（${user.displayName}）`}
      closeOnClickOutside={false}
      closeOnEscape={false}
      withCloseButton={false}
      centered
    >
      {password !== undefined ? (
        <section aria-label={m.password}>
          <Text>{m.passwordLead}</Text>
          <Group gap="sm" align="center" mt="sm">
            <Text component="span" fw={700}>
              {m.password}：
            </Text>
            <code className="secret-key" data-testid="result-password">
              {password}
            </code>
            <CopyButton
              value={password}
              label={messages.auth.form.copy}
              ariaLabel={m.copyPassword}
              guidance={messages.auth.form.copyGuidance}
            />
          </Group>
          {user.initialPasswordExpiresAt ? (
            <Text size="sm" mt="xs">
              {m.passwordExpires(formatDateTime(user.initialPasswordExpiresAt))}
            </Text>
          ) : null}
        </section>
      ) : null}
      {code ? (
        <section aria-label={m.codeLead} style={{ marginTop: 'var(--sp-4)' }}>
          <Text>
            <strong>{m.codeWarn}</strong>
            {m.codeBody}
          </Text>
          <Group gap="sm" align="center" mt="sm">
            <Text component="span" fw={700}>
              {m.codeLead}：
            </Text>
            <code className="secret-key" data-testid="result-code">
              {groupBy4(code, '-')}
            </code>
            <CopyButton
              value={code}
              label={messages.auth.form.copy}
              ariaLabel={m.copyCode}
              guidance={m.copyCodeGuidance}
            />
          </Group>
          <Text size="sm" mt="xs">
            {user.mfaEnrollCodeExpiresAt
              ? m.codeExpires(formatDateTime(user.mfaEnrollCodeExpiresAt))
              : m.codeExpires24}
          </Text>
        </section>
      ) : null}
      <Group justify="flex-end" mt="lg">
        <Button data-autofocus onClick={onClose}>
          {m.close}
        </Button>
      </Group>
    </AppModal>
  );
}
