import { Anchor, Button, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { apiFetch } from '../api/client';
import { isApiError } from '../api/problem';
import { storeSession } from '../api/session';
import { AuthCard } from '../components/AuthCard';
import { FormAlert } from '../components/FormAlert';
import { FormErrorSummary } from '../components/FormErrorSummary';
import { PageHeading } from '../components/PageHeading';
import { useLogout } from '../hooks/useLogout';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import { isTotpCode, normalizeTotpCode } from '../lib/codes';
import { useValidatedForm } from '../lib/form';
import { safeReturnTo } from '../lib/returnTo';
import { messages } from '../messages';
import type { Session } from '../shared';
import { destinationFor } from './Scr01LoginPage';

const m = messages.auth.mfaVerify;

function validate(v: { code: string }) {
  const code = normalizeTotpCode(v.code);
  if (code === '') return { code: m.codeRequired };
  if (!isTotpCode(code)) return { code: m.codeFormat };
  return {};
}

/** SCR-02 多要素認証の確認（DES-004・DES-124） */
export function MfaVerifyPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const restart = useLogout(null);

  const form = useValidatedForm({ code: '' }, validate, 'mfa');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);

  // 自動では送信しない（誤送信が失敗回数に数えられるため）。Enter か［確認］で送る。
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.validateAll()) return;

    setBusy(true);
    try {
      const session = await apiFetch<Session>('/auth/mfa/verify', {
        method: 'POST',
        body: { code: normalizeTotpCode(form.values.code) },
      });
      storeSession(queryClient, session);
      void navigate(destinationFor(session, returnTo), { replace: true });
    } catch (error) {
      setBusy(false);
      if (isApiError(error) && error.code === 'MFA_CODE_INVALID') {
        form.setServerErrors({ code: m.invalid });
        form.focusField('code');
      } else if (isApiError(error) && error.code === 'ACCOUNT_LOCKED') {
        setFormError({ message: m.locked });
      } else {
        setFormError(describeApiError(error));
      }
    }
  };

  return (
    <AuthCard>
      <PageHeading title={m.title} />
      <Text mb="md">{m.lead}</Text>
      <FormAlert tone="error" error={formError} />
      <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />
      <form onSubmit={(e) => void submit(e)} noValidate>
        <TextInput
          {...form.fieldProps('code')}
          label={`${m.code}${messages.auth.form.required}`}
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={12}
          aria-required
          mb="md"
        />
        <Button type="submit" fullWidth loading={busy} loaderProps={{ size: 'xs' }}>
          {busy ? m.submitting : m.submit}
        </Button>
      </form>
      <Text mt="md">
        <Anchor component="button" type="button" onClick={() => restart.mutate()}>
          {m.restart}
        </Anchor>
      </Text>
      <Text size="sm" mt="sm">
        {m.help}
      </Text>
    </AuthCard>
  );
}
