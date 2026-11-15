import { Button, Group, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { apiFetch } from '../api/client';
import { isApiError } from '../api/problem';
import { storeSession, useSession } from '../api/session';
import { AuthCard } from '../components/AuthCard';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FormAlert } from '../components/FormAlert';
import { FormErrorSummary } from '../components/FormErrorSummary';
import { PageHeading } from '../components/PageHeading';
import { PasswordConditions } from '../components/PasswordConditions';
import { SecretInput } from '../components/SecretInput';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import { useValidatedForm, type FieldErrors } from '../lib/form';
import { newPasswordError, passwordCodeMessage, passwordLength } from '../lib/password';
import { messages } from '../messages';
import { STATE_PATH } from '../routes/layouts';
import type { Session } from '../shared';

const m = messages.auth.password;

type Field = 'currentPassword' | 'newPassword' | 'confirmPassword';

/** SCR-04 パスワード変更（DES-003・DES-124）。初回の変更と任意の変更を兼ねる。 */
export function PasswordChangePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  const initial = session?.state === 'password_change_required';
  const loginId = session?.user.loginId;

  const form = useValidatedForm<Field>(
    { currentPassword: '', newPassword: '', confirmPassword: '' },
    (v) => {
      const errors: FieldErrors<Field> = {};
      if (v.currentPassword === '') errors.currentPassword = m.currentRequired;
      if (v.newPassword === '') errors.newPassword = m.nextRequired;
      else {
        const message = newPasswordError(v.newPassword, loginId);
        if (message) errors.newPassword = message;
      }
      if (v.confirmPassword === '') errors.confirmPassword = m.confirmRequired;
      else if (v.confirmPassword !== v.newPassword) errors.confirmPassword = m.mismatch;
      return errors;
    },
    'pw',
  );
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const goBack = () => {
    // 任意の変更は元の画面へ（履歴がなければダッシュボード）
    if (location.key !== 'default') void navigate(-1);
    else void navigate('/', { replace: true });
  };

  const dirty = Object.values(form.values).some((v) => v !== '');
  const cancel = () => (dirty ? setConfirmDiscard(true) : goBack());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.validateAll()) return;

    setBusy(true);
    try {
      const next = await apiFetch<Session>('/auth/password', {
        method: 'POST',
        body: {
          currentPassword: form.values.currentPassword,
          newPassword: form.values.newPassword,
        },
      });
      storeSession(queryClient, next);
      notifications.show({ message: m.done, color: 'green' });
      if (initial) void navigate(STATE_PATH[next.state], { replace: true });
      else goBack();
    } catch (error) {
      setBusy(false);
      handleError(error);
    }
  };

  const handleError = (error: unknown) => {
    if (isApiError(error) && error.code === 'CURRENT_PASSWORD_INCORRECT') {
      form.setServerErrors({ currentPassword: m.currentIncorrect });
      form.focusField('currentPassword');
      return;
    }
    if (isApiError(error) && error.code === 'ACCOUNT_LOCKED') {
      setFormError({ message: m.locked });
      return;
    }
    if (isApiError(error) && error.code === 'VALIDATION_FAILED' && error.errors.length > 0) {
      const fieldErrors: FieldErrors<Field> = {};
      const others: string[] = [];
      for (const fe of error.errors) {
        const text = passwordCodeMessage(fe.code, {
          initial,
          length: passwordLength(form.values.newPassword),
        });
        const field: Field | null =
          fe.field === 'currentPassword'
            ? 'currentPassword'
            : fe.field === 'newPassword'
              ? 'newPassword'
              : null;
        if (field && (text ?? fe.message)) fieldErrors[field] ??= text ?? fe.message;
        else others.push(text ?? fe.message);
      }
      form.setServerErrors(fieldErrors);
      if (others.length > 0) setFormError({ message: others.join(' ') });
      const first = (['currentPassword', 'newPassword'] as const).find((k) => fieldErrors[k]);
      if (first) form.focusField(first);
      return;
    }
    setFormError(describeApiError(error));
  };

  return (
    <AuthCard>
      <PageHeading title={initial ? m.titleInitial : m.titleChange} />
      <Text mb="md">{initial ? m.leadInitial : m.leadChange}</Text>
      <FormAlert tone="error" error={formError} />
      <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />
      <form onSubmit={(e) => void submit(e)} noValidate>
        <SecretInput
          {...form.fieldProps('currentPassword')}
          label={m.current}
          name="currentPassword"
          autoComplete="current-password"
          mb="md"
        />
        <SecretInput
          {...form.fieldProps('newPassword')}
          label={m.next}
          name="newPassword"
          autoComplete="new-password"
          mb="xs"
        />
        <PasswordConditions password={form.values.newPassword} loginId={loginId} />
        <SecretInput
          {...form.fieldProps('confirmPassword')}
          label={m.confirm}
          name="confirmPassword"
          autoComplete="new-password"
          mt="md"
          mb="md"
        />
        <Group gap="sm">
          <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
            {busy ? m.submitting : m.submit}
          </Button>
          {initial ? null : (
            <Button type="button" variant="default" onClick={cancel} disabled={busy}>
              {m.cancel}
            </Button>
          )}
        </Group>
      </form>
      <ConfirmDialog
        opened={confirmDiscard}
        title={m.discardTitle}
        runLabel={m.discard}
        busyLabel={m.discard}
        cancelLabel={m.keepEditing}
        onRun={() => {
          setConfirmDiscard(false);
          goBack();
        }}
        onCancel={() => setConfirmDiscard(false)}
      >
        <Text>{m.discardBody}</Text>
      </ConfirmDialog>
    </AuthCard>
  );
}
