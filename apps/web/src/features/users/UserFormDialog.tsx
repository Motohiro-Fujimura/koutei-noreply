import { Button, Group, NativeSelect, Text, TextInput } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../api/client';
import { isApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { FormAlert } from '../../components/FormAlert';
import { FormErrorSummary } from '../../components/FormErrorSummary';
import { PasswordConditions } from '../../components/PasswordConditions';
import { SecretInput } from '../../components/SecretInput';
import { useDiscardClose } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { useValidatedForm, type FieldErrors } from '../../lib/form';
import {
  newPasswordError,
  passwordCodeMessage,
  generatePassword,
  passwordLength,
} from '../../lib/password';
import { messages } from '../../messages';
import {
  LOGIN_ID_PATTERN,
  MAX_LENGTH,
  type Role,
  type User,
  type UserWithEnrollmentCode,
} from '../../shared';
import { isReauthCancelled } from '../auth/ReauthDialog';

const m = messages.users.dialog;

export type UserFormMode = 'create' | 'edit' | 'reset';

type Field = 'loginId' | 'displayName' | 'role' | 'initialPassword';

export interface UserFormResult {
  mode: UserFormMode;
  user: UserWithEnrollmentCode;
  /** 設定した初期パスワード（結果のダイアログで1度だけ見せる） */
  password?: string;
}

const ROLES: Role[] = ['admin', 'member', 'viewer'];

function normalizeName(value: string): string {
  return value.normalize('NFKC').trim();
}

/**
 * ユーザーの登録・編集・パスワード再設定のダイアログ（設計 7.14）。
 * 重要な操作（管理者の登録・権限の変更・パスワードの再設定）は、サーバーが 403 REAUTH_REQUIRED を返したら
 * 再認証（`runWithReauth`）を経て同じ内容で1回だけ送り直す。
 */
export function UserFormDialog({
  mode,
  user,
  selfId,
  runWithReauth,
  onClose,
  onDone,
  onConflict,
}: {
  mode: UserFormMode;
  /** 編集・再設定の対象 */
  user?: User | undefined;
  selfId: string;
  runWithReauth: <T>(action: () => Promise<T>) => Promise<T>;
  onClose: () => void;
  onDone: (result: UserFormResult) => void;
  /** 版の競合（他の管理者が先に更新）。一覧の取り直しは呼び出し側 */
  onConflict: () => void;
}) {
  const isSelf = user?.id === selfId;
  const form = useValidatedForm<Field>(
    {
      loginId: '',
      displayName: user?.displayName ?? '',
      role: user?.role ?? 'member',
      initialPassword: '',
    },
    (v) => {
      const errors: FieldErrors<Field> = {};
      if (mode === 'create') {
        const id = v.loginId.trim().toLowerCase();
        if (id === '') errors.loginId = m.loginIdRequired;
        else if (!LOGIN_ID_PATTERN.test(id)) errors.loginId = m.loginIdFormat;
      }
      if (mode !== 'reset') {
        const name = normalizeName(v.displayName);
        if (name === '') errors.displayName = m.displayNameRequired;
        else if ([...name].length > MAX_LENGTH.displayName)
          errors.displayName = m.displayNameInvalid;
      }
      if (mode !== 'edit') {
        if (v.initialPassword === '') errors.initialPassword = m.passwordRequired;
        else {
          const loginId = mode === 'create' ? v.loginId.trim().toLowerCase() : user?.loginId;
          const message = newPasswordError(v.initialPassword, loginId);
          if (message) errors.initialPassword = message;
        }
      }
      return errors;
    },
    `user-${mode}`,
  );
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [confirmAdmin, setConfirmAdmin] = useState(false);
  // 再認証が取り消されたら、送信のボタンへ焦点を戻す（設計 5.13・9.3。RVF-015・025）。
  // 管理者にする確認を経た場合は、確認のダイアログ（焦点の戻り先）が閉じて消えている。
  // 経ない場合（パスワードの再設定・管理者から他の権限への変更）も、送信中はボタンが無効で焦点を失うので同じく戻す
  const submitRef = useRef<HTMLButtonElement>(null);
  const [restoreFocus, setRestoreFocus] = useState(0);
  useEffect(() => {
    if (restoreFocus === 0) return;
    // Mantine の焦点戻し（閉じて 10ms 後）より先に動く。Mantine は焦点が body か閉じた時点の要素のときだけ
    // 戻すので、ここで移した焦点は上書きされない。ボタンの無効（送信中）が解けてから行う
    const timer = setTimeout(() => submitRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [restoreFocus]);
  // 入力が変わっていれば、キャンセル・Esc で破棄の確認を出す（設計 6.2）
  const { requestClose, discardDialog } = useDiscardClose(form.dirty, onClose);

  const title = mode === 'create' ? m.createTitle : mode === 'edit' ? m.editTitle : m.resetTitle;
  const submitLabel =
    mode === 'create' ? m.submitCreate : mode === 'edit' ? m.submitEdit : m.submitReset;
  const busyLabel = mode === 'create' ? m.busyCreate : mode === 'edit' ? m.busyEdit : m.busyReset;

  const role = form.values.role as Role;
  const loginIdForConditions =
    mode === 'create' ? form.values.loginId.trim().toLowerCase() : user?.loginId;

  // 管理者にするときは、先に確認（登録コードを1度だけ表示する旨。設計 7.14）
  const needsAdminConfirm =
    (mode === 'create' && role === 'admin') ||
    (mode === 'edit' && role === 'admin' && user?.role !== 'admin');

  const send = async () => {
    setBusy(true);
    setFormError(null);
    try {
      let result: UserWithEnrollmentCode;
      let password: string | undefined;
      if (mode === 'create') {
        password = form.values.initialPassword;
        const body = {
          loginId: form.values.loginId.trim().toLowerCase(),
          displayName: normalizeName(form.values.displayName),
          role,
          initialPassword: password,
        };
        result = await runWithReauth(() =>
          apiFetch<UserWithEnrollmentCode>('/users', { method: 'POST', body }),
        );
      } else if (mode === 'edit' && user) {
        const body: { version: number; displayName?: string; role?: Role } = {
          version: user.version,
        };
        const name = normalizeName(form.values.displayName);
        if (name !== user.displayName) body.displayName = name;
        if (role !== user.role) body.role = role;
        result = await runWithReauth(() =>
          apiFetch<UserWithEnrollmentCode>(`/users/${user.id}`, { method: 'PATCH', body }),
        );
      } else if (mode === 'reset' && user) {
        password = form.values.initialPassword;
        const body = { version: user.version, initialPassword: password };
        result = await runWithReauth(() =>
          apiFetch<UserWithEnrollmentCode>(`/users/${user.id}/password-reset`, {
            method: 'POST',
            body,
          }),
        );
      } else {
        return;
      }
      onDone({ mode, user: result, ...(password !== undefined ? { password } : {}) });
    } catch (error) {
      setBusy(false);
      if (isReauthCancelled(error)) {
        // やめた：何も変わらず、入力は残す
        setRestoreFocus((n) => n + 1);
        return;
      }
      handleError(error);
    }
  };

  const handleError = (error: unknown) => {
    if (!isApiError(error)) {
      setFormError(describeApiError(error));
      return;
    }
    if (error.code === 'VERSION_CONFLICT') {
      onConflict();
      return;
    }
    if (error.code === 'DUPLICATE_VALUE' || error.code === 'VALIDATION_FAILED') {
      const fieldErrors: FieldErrors<Field> = {};
      const others: string[] = [];
      for (const fe of error.errors) {
        const field: Field | null =
          fe.field === 'loginId'
            ? 'loginId'
            : fe.field === 'displayName'
              ? 'displayName'
              : fe.field === 'initialPassword'
                ? 'initialPassword'
                : null;
        let text: string | undefined;
        if (field === 'loginId') {
          text = fe.code === 'DUPLICATE' ? m.loginIdDuplicate : m.loginIdFormat;
        } else if (field === 'displayName') {
          text = fe.code === 'DUPLICATE' ? m.displayNameDuplicate : m.displayNameInvalid;
        } else {
          text = passwordCodeMessage(fe.code, {
            length: passwordLength(form.values.initialPassword),
          });
        }
        const message = text ?? fe.message;
        if (field) fieldErrors[field] ??= message;
        else others.push(message);
      }
      if (error.code === 'DUPLICATE_VALUE' && error.errors.length === 0) {
        // 項目が分からない競合（別の経路が同じ値を先に登録した）。編集では変えられる表示名の欄に、
        // 登録ではどちらか分からないのでフォームの上部に出す（RV1-006）
        if (mode === 'edit') fieldErrors.displayName = m.displayNameDuplicate;
        else others.push(m.duplicateValue);
      }
      form.setServerErrors(fieldErrors);
      if (others.length > 0) setFormError({ message: others.join(' ') });
      const first = (['loginId', 'displayName', 'initialPassword'] as const).find(
        (k) => fieldErrors[k],
      );
      if (first) form.focusField(first);
      return;
    }
    if (error.code === 'USER_ANONYMIZED') setFormError({ message: m.anonymizedTarget });
    else if (error.code === 'SELF_OPERATION_NOT_ALLOWED')
      setFormError({ message: m.selfNotAllowed });
    else if (error.code === 'ACCOUNT_LOCKED')
      setFormError({ message: messages.auth.reauth.locked });
    else setFormError(describeApiError(error));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.validateAll()) return;
    if (mode === 'edit' && user) {
      const changed =
        normalizeName(form.values.displayName) !== user.displayName || role !== user.role;
      if (!changed) {
        setFormError({ message: m.noChange });
        return;
      }
    }
    if (needsAdminConfirm) {
      setConfirmAdmin(true);
      return;
    }
    void send();
  };

  return (
    <>
      <AppModal
        opened
        onClose={busy ? () => undefined : requestClose}
        title={title}
        closeOnClickOutside={false}
        withCloseButton={false}
        centered
      >
        {mode === 'edit' || mode === 'reset' ? (
          <Text size="sm" mb="sm">
            {user?.loginId}
          </Text>
        ) : null}
        <FormAlert tone="error" error={formError} />
        <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />
        <form onSubmit={submit} noValidate>
          {mode === 'create' ? (
            <TextInput
              {...form.fieldProps('loginId')}
              label={`${m.loginId}${messages.auth.form.required}`}
              description={m.loginIdHint}
              name="loginId"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-required
              data-autofocus
              mb="sm"
            />
          ) : null}
          {mode !== 'reset' ? (
            <TextInput
              {...form.fieldProps('displayName')}
              label={`${m.displayName}${messages.auth.form.required}`}
              name="displayName"
              autoComplete="off"
              aria-required
              {...(mode === 'edit' ? { 'data-autofocus': true } : {})}
              mb="sm"
            />
          ) : null}
          {mode !== 'reset' ? (
            <NativeSelect
              id={form.fieldId('role')}
              label={`${m.role}${messages.auth.form.required}`}
              aria-required
              value={form.values.role}
              disabled={isSelf}
              description={isSelf ? messages.users.reason.self : undefined}
              data={ROLES.map((r) => ({ value: r, label: messages.users.role[r] }))}
              onChange={(e) => form.setValue('role', e.currentTarget.value)}
              mb="sm"
            />
          ) : null}
          {mode !== 'edit' ? (
            <>
              <SecretInput
                {...form.fieldProps('initialPassword')}
                label={m.initialPassword}
                name="initialPassword"
                autoComplete="new-password"
                data-autofocus={mode === 'reset' ? true : undefined}
                mb="xs"
              />
              <Group gap="sm" mb="xs">
                <Button
                  type="button"
                  size="compact-sm"
                  variant="default"
                  onClick={() => form.setValue('initialPassword', generatePassword())}
                >
                  {m.generate}
                </Button>
              </Group>
              <PasswordConditions
                password={form.values.initialPassword}
                loginId={loginIdForConditions}
              />
            </>
          ) : null}
          <Group justify="flex-end" mt="lg" gap="sm">
            <Button type="button" variant="default" onClick={requestClose} disabled={busy}>
              {m.cancel}
            </Button>
            <Button ref={submitRef} type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
              {busy ? busyLabel : submitLabel}
            </Button>
          </Group>
        </form>
      </AppModal>
      <ConfirmDialog
        opened={confirmAdmin}
        title={messages.users.confirm.adminTitle}
        runLabel={messages.users.confirm.adminRun}
        busyLabel={busyLabel}
        onRun={() => {
          setConfirmAdmin(false);
          void send();
        }}
        onCancel={() => setConfirmAdmin(false)}
      >
        <Text>{messages.users.confirm.adminBody}</Text>
      </ConfirmDialog>
      {discardDialog}
    </>
  );
}
