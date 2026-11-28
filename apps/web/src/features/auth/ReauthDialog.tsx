import { Button, Group, Text, TextInput } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { apiFetch } from '../../api/client';
import { isApiError } from '../../api/problem';
import { FormAlert } from '../../components/FormAlert';
import { useAlertDialogRole } from '../../hooks/useAlertDialogRole';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { isTotpCode, normalizeTotpCode } from '../../lib/codes';
import { Z_REAUTH_DIALOG } from '../../lib/layers';
import { messages } from '../../messages';

const m = messages.auth.reauth;

/** 再認証をやめた（元の操作は何も変わらない） */
export class ReauthCancelled extends Error {
  constructor() {
    super('reauth cancelled');
    this.name = 'ReauthCancelled';
  }
}

export function isReauthCancelled(error: unknown): error is ReauthCancelled {
  return error instanceof ReauthCancelled;
}

/**
 * 再認証ダイアログ（設計 5.13、DES-126）。role="alertdialog"。最初の焦点は確認コードの欄。
 * 成功したら onSuccess（呼び出し側が元の操作を同じ内容で1回だけ送り直す）。
 */
export function ReauthDialog({
  opened,
  onSuccess,
  onCancel,
}: {
  opened: boolean;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const roleRef = useAlertDialogRole();
  const inputId = useId();
  const [code, setCode] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const value = normalizeTotpCode(code);
    if (!value) {
      setFieldError(messages.auth.mfaVerify.codeRequired);
      return;
    }
    if (!isTotpCode(value)) {
      setFieldError(messages.auth.mfaVerify.codeFormat);
      return;
    }
    setFieldError(null);
    setFormError(null);
    setBusy(true);
    try {
      await apiFetch('/auth/reauth', { method: 'POST', body: { code: value } });
      setCode('');
      onSuccess();
    } catch (error) {
      if (isApiError(error) && error.code === 'MFA_CODE_INVALID') {
        setFieldError(m.invalid);
        document.getElementById(inputId)?.focus();
      } else if (isApiError(error) && error.code === 'ACCOUNT_LOCKED') {
        setFormError({ message: m.locked });
      } else {
        setFormError(describeApiError(error));
      }
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    setCode('');
    setFieldError(null);
    setFormError(null);
    onCancel();
  };

  return (
    <AppModal
      opened={opened}
      onClose={busy ? () => undefined : cancel}
      title={m.title}
      closeOnClickOutside={false}
      withCloseButton={false}
      centered
      // 登録・確認のダイアログの上に重ねて出るため、それらより前に出す（BUG-009）
      zIndex={Z_REAUTH_DIALOG}
    >
      <form ref={roleRef} onSubmit={(e) => void submit(e)} noValidate>
        <FormAlert tone="error" error={formError} />
        <Text size="sm" mb="sm">
          {m.lead}
        </Text>
        <TextInput
          id={inputId}
          label={`${m.code}${messages.auth.form.required}`}
          aria-required
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={12}
          data-autofocus
          value={code}
          onChange={(e) => {
            setCode(e.currentTarget.value);
            setFieldError(null);
          }}
          error={fieldError ? `${messages.auth.form.errorMark}${fieldError}` : undefined}
        />
        <Group justify="flex-end" mt="lg" gap="sm">
          <Button variant="default" type="button" onClick={cancel} disabled={busy}>
            {m.cancel}
          </Button>
          <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
            {busy ? m.submitting : m.submit}
          </Button>
        </Group>
      </form>
    </AppModal>
  );
}

/**
 * 重要な操作の前の再認証（設計 5.13）。
 * `run(action)`：action を実行し、403 REAUTH_REQUIRED を受けたら再認証ダイアログを出し、
 * 成功したら action を同じ内容で1回だけ送り直す（action は最大2回。送り直しの失敗はそのまま投げ、
 * ダイアログを重ねて出さない）。やめたら ReauthCancelled を投げる。
 * 再認証の待ちの間に別の `run` が REAUTH_REQUIRED を受けたときは、同じ再認証の完了を待つ
 * （決着しないまま残さない。RV1-016）。
 */
export function useReauth(): {
  run: <T>(action: () => Promise<T>) => Promise<T>;
  dialog: ReactNode;
} {
  const [opened, setOpened] = useState(false);
  const waiting = useRef<{
    promise: Promise<void>;
    resolve: () => void;
    reject: (e: unknown) => void;
  } | null>(null);

  const waitForReauth = useCallback((): Promise<void> => {
    if (waiting.current) return waiting.current.promise;
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    waiting.current = { promise, resolve, reject };
    setOpened(true);
    return promise;
  }, []);

  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      try {
        return await action();
      } catch (error) {
        if (!(isApiError(error) && error.code === 'REAUTH_REQUIRED')) throw error;
      }
      await waitForReauth();
      return action();
    },
    [waitForReauth],
  );

  const settle = (outcome: 'success' | 'cancel') => {
    const current = waiting.current;
    waiting.current = null;
    setOpened(false);
    if (!current) return;
    if (outcome === 'success') current.resolve();
    else current.reject(new ReauthCancelled());
  };

  const dialog = (
    <ReauthDialog
      opened={opened}
      onSuccess={() => settle('success')}
      onCancel={() => settle('cancel')}
    />
  );
  return { run, dialog };
}
