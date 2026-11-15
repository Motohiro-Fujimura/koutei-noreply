import { Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { apiFetch } from '../../api/client';
import { isApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { FormAlert } from '../../components/FormAlert';
import { useDiscardClose } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { messages } from '../../messages';
import type { User, UserWithEnrollmentCode } from '../../shared';
import { isReauthCancelled } from '../auth/ReauthDialog';

const m = messages.users;

export type ConfirmKind = 'deactivate' | 'resetMfa' | 'anonymize';

/**
 * 確認ダイアログつきの操作（設計 5.7・7.14）：無効化・多要素認証の初期化・匿名化。
 * 初期化・匿名化は再認証（5.13）を経る。匿名化はログインID の入力が一致するまで実行できない。
 */
export function ActionConfirm({
  kind,
  user,
  lastAdminWarning,
  runWithReauth,
  onClose,
  onDone,
  onConflict,
}: {
  kind: ConfirmKind;
  user: User;
  /** 無効化で管理者が1名だけになる場合の警告 */
  lastAdminWarning: boolean;
  runWithReauth: <T>(action: () => Promise<T>) => Promise<T>;
  onClose: () => void;
  onDone: (kind: ConfirmKind, result: UserWithEnrollmentCode) => void;
  onConflict: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorText | null>(null);
  const [typed, setTyped] = useState('');
  // 匿名化の確認入力がある間は、やめる・Esc で破棄の確認を出す（設計 6.2）
  const { requestClose, discardDialog } = useDiscardClose(typed !== '', onClose);

  const name = user.displayName;
  const c = m.confirm;
  const title =
    kind === 'deactivate'
      ? c.deactivateTitle(name)
      : kind === 'resetMfa'
        ? c.resetMfaTitle(name)
        : c.anonymizeTitle(name);
  const runLabel =
    kind === 'deactivate' ? c.deactivateRun : kind === 'resetMfa' ? c.resetMfaRun : c.anonymizeRun;
  const busyLabel =
    kind === 'deactivate'
      ? c.deactivateBusy
      : kind === 'resetMfa'
        ? c.resetMfaBusy
        : c.anonymizeBusy;

  const run = async () => {
    setBusy(true);
    setError(null);
    const path =
      kind === 'deactivate' ? 'deactivate' : kind === 'resetMfa' ? 'mfa-reset' : 'anonymize';
    const action = () =>
      apiFetch<UserWithEnrollmentCode>(`/users/${user.id}/${path}`, {
        method: 'POST',
        body: { version: user.version },
      });
    try {
      // 無効化は、対象が管理者のときだけサーバーが再認証を求める（SEC-056）。求められなければそのまま実行される
      const result = await runWithReauth(action);
      onDone(kind, result);
    } catch (e) {
      setBusy(false);
      if (isReauthCancelled(e)) return;
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') onConflict();
      else if (isApiError(e) && e.code === 'USER_ACTIVE')
        setError({ message: m.dialog.userActive });
      else if (isApiError(e) && e.code === 'USER_ANONYMIZED') {
        setError({ message: m.dialog.anonymizedTarget });
      } else if (isApiError(e) && e.code === 'SELF_OPERATION_NOT_ALLOWED') {
        setError({ message: m.dialog.selfNotAllowed });
      } else if (isApiError(e) && e.code === 'ACCOUNT_LOCKED') {
        setError({ message: messages.auth.reauth.locked });
      } else setError(describeApiError(e));
    }
  };

  return (
    <>
      <ConfirmDialog
        opened
        title={title}
        runLabel={runLabel}
        busyLabel={busyLabel}
        busy={busy}
        danger
        runDisabled={kind === 'anonymize' && typed !== user.loginId}
        onRun={() => void run()}
        onCancel={requestClose}
        error={<FormAlert tone="error" error={error} />}
      >
        {kind === 'deactivate' ? (
          <>
            <Text>{c.deactivateBody}</Text>
            {lastAdminWarning ? (
              <Text mt="sm" fw={700}>
                {c.deactivateLastAdmin}
              </Text>
            ) : null}
          </>
        ) : null}
        {kind === 'resetMfa' ? <Text>{c.resetMfaBody}</Text> : null}
        {kind === 'anonymize' ? (
          <>
            <Text>
              {c.anonymizeBody(name)} <strong>{c.anonymizeIrreversible}</strong>
            </Text>
            <Text mt="sm">{c.anonymizeType(user.loginId)}</Text>
            <TextInput
              label={c.anonymizeInput}
              value={typed}
              onChange={(e) => setTyped(e.currentTarget.value)}
              autoComplete="off"
              spellCheck={false}
              mt="xs"
            />
            <Text size="sm" mt="sm">
              {c.anonymizeMemo}
            </Text>
          </>
        ) : null}
      </ConfirmDialog>
      {discardDialog}
    </>
  );
}
