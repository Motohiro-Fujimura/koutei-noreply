import { Button, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { apiFetch, fetchSession } from '../api/client';
import { setForcedLoginNotice } from '../api/loginNotice';
import { isApiError } from '../api/problem';
import { SESSION_QUERY_KEY, storeSession, type LoginNotice } from '../api/session';
import { AuthCard } from '../components/AuthCard';
import { FormAlert } from '../components/FormAlert';
import { FormErrorSummary } from '../components/FormErrorSummary';
import { PageHeading } from '../components/PageHeading';
import { SecretInput } from '../components/SecretInput';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import { useValidatedForm } from '../lib/form';
import { safeReturnTo } from '../lib/returnTo';
import { messages } from '../messages';
import { STATE_PATH } from '../routes/layouts';
import type { Session } from '../shared';

const m = messages.auth.login;

/** ログイン・第二要素の確認の成功後の行き先（設計 7.1・4.2）。通常の状態だけ、戻り先（検証済み）へ。 */
export function destinationFor(session: Session, returnTo: string): string {
  if (session.state === 'ok') return returnTo;
  if (session.state === 'mfa_verification_required' && returnTo !== '/') {
    return `${STATE_PATH.mfa_verification_required}?returnTo=${encodeURIComponent(returnTo)}`;
  }
  return STATE_PATH[session.state];
}

function validate(v: { loginId: string; password: string }) {
  return {
    ...(v.loginId.trim() === '' ? { loginId: m.loginIdRequired } : {}),
    ...(v.password === '' ? { password: m.passwordRequired } : {}),
  };
}

const NOTICE_TEXT: Record<LoginNotice, string> = {
  idle: messages.auth.notice.idle,
  expired: messages.auth.notice.expired,
  timeout: messages.auth.notice.timeout,
  loggedOut: messages.auth.notice.loggedOut,
  locked: messages.auth.notice.locked,
  initialPasswordExpired: messages.auth.notice.initialPasswordExpired,
};

/** SCR-01 ログイン（DES-002・DES-124） */
export function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const returnTo = safeReturnTo(params.get('returnTo'));
  const notice = (location.state as { notice?: LoginNotice } | null)?.notice;

  // 案内は遷移の state で受け取り済み。覚えていた値は捨てる（RV1-005）
  useEffect(() => {
    setForcedLoginNotice(null);
  }, []);

  const form = useValidatedForm({ loginId: '', password: '' }, validate, 'login');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);

  // ログイン済みで開いたときは先へ移す（設計 7.1）。案内つきで戻された（ログアウト済み）ときは確認しない。
  // フォームの表示を待たせないよう、画面は先に出して裏で確認する。
  useEffect(() => {
    if (notice) return undefined;
    const cached = queryClient.getQueryState(SESSION_QUERY_KEY);
    if (cached?.status === 'success' && cached.data) {
      void navigate(destinationFor(cached.data as Session, returnTo), { replace: true });
      return undefined;
    }
    const controller = new AbortController();
    fetchSession(controller.signal)
      .then((session) => {
        storeSession(queryClient, session);
        void navigate(destinationFor(session, returnTo), { replace: true });
      })
      .catch(() => undefined); // 未ログイン（401）・通信失敗は、そのままフォームを使う
    return () => controller.abort();
  }, [notice, queryClient, navigate, returnTo]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!form.validateAll()) return;

    setBusy(true);
    try {
      const session = await apiFetch<Session>('/auth/login', {
        method: 'POST',
        body: { loginId: form.values.loginId.trim(), password: form.values.password },
      });
      storeSession(queryClient, session);
      void navigate(destinationFor(session, returnTo), { replace: true });
    } catch (error) {
      // 失敗：ID は残し、パスワード欄は空にして焦点を移す（設計 7.1）
      form.clearField('password');
      if (isApiError(error) && error.code === 'LOGIN_FAILED') {
        setFormError({ message: m.failed });
      } else if (isApiError(error) && error.code === 'ACCOUNT_LOCKED') {
        setFormError({ message: m.locked });
      } else if (isApiError(error) && error.code === 'INITIAL_PASSWORD_EXPIRED') {
        setFormError({ message: m.initialExpired });
      } else {
        setFormError(describeApiError(error));
      }
      setBusy(false);
      form.focusField('password');
    }
  };

  return (
    <>
      <AuthCard>
        <PageHeading title={m.title} />
        {notice ? <FormAlert tone="info">{NOTICE_TEXT[notice]}</FormAlert> : null}
        <FormAlert tone="error" error={formError} />
        <FormErrorSummary items={form.errorList} fieldId={form.fieldId} />
        <form onSubmit={(e) => void submit(e)} noValidate>
          <TextInput
            {...form.fieldProps('loginId')}
            label={`${m.loginId}${messages.auth.form.required}`}
            name="loginId"
            autoComplete="username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-required
            mb="md"
          />
          <SecretInput
            {...form.fieldProps('password')}
            label={m.password}
            name="password"
            autoComplete="current-password"
            mb="md"
          />
          <Button type="submit" fullWidth loading={busy} loaderProps={{ size: 'xs' }}>
            {busy ? m.submitting : m.submit}
          </Button>
        </form>
        <Text size="sm" mt="md">
          {m.forgot}
        </Text>
        <Text size="sm" mt="xs" c="dimmed">
          {m.disabledHint}
        </Text>
      </AuthCard>
      <section className="auth-purpose" aria-label={m.purposeTitle}>
        {m.purpose}
      </section>
    </>
  );
}
