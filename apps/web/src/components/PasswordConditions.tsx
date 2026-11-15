import { List, Text } from '@mantine/core';
import { passwordConditions } from '../lib/password';
import { messages } from '../messages';

/**
 * 新しいパスワードの条件を ✓／✗ と文字で示す（色だけにしない。設計 7.4）。
 * 強さのメーターは出さない（条件の達成と誤解させるため）。
 */
export function PasswordConditions({
  password,
  loginId,
}: {
  password: string;
  loginId?: string | undefined;
}) {
  const conditions = passwordConditions(password, loginId);
  return (
    <div
      role="group"
      aria-label={messages.auth.password.conditions}
      className="password-conditions"
    >
      <Text size="sm" fw={700}>
        {messages.auth.password.conditions}
      </Text>
      <List listStyleType="none" pl={0} spacing={2} size="sm">
        {conditions.map((c) => (
          <List.Item key={c.id} data-ok={c.ok}>
            <span aria-hidden="true">{c.ok ? '✓' : '✗'}</span> {c.text}
            <span className="visually-hidden">
              （{c.ok ? messages.auth.password.met : messages.auth.password.unmet}）
            </span>
          </List.Item>
        ))}
      </List>
    </div>
  );
}
