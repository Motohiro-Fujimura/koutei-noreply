import { Button, Group, Skeleton, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { apiFetch } from '../api/client';
import { isApiError } from '../api/problem';
import { storeSession } from '../api/session';
import { AuthCard } from '../components/AuthCard';
import { CopyButton } from '../components/CopyButton';
import { FormAlert } from '../components/FormAlert';
import { FormErrorSummary } from '../components/FormErrorSummary';
import { PageHeading } from '../components/PageHeading';
import { QrCode } from '../components/QrCode';
import { useIsPhone } from '../hooks/useIsPhone';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import {
  groupBy4,
  isEnrollmentCode,
  isTotpCode,
  normalizeEnrollmentCode,
  normalizeTotpCode,
} from '../lib/codes';
import { useValidatedForm } from '../lib/form';
import { messages } from '../messages';
import type { MfaEnrollment, Session } from '../shared';

const m = messages.auth.mfaEnroll;

function validateEnrollmentCode(v: { enrollmentCode: string }) {
  const code = normalizeEnrollmentCode(v.enrollmentCode);
  if (code === '') return { enrollmentCode: m.codeRequired };
  if (!isEnrollmentCode(code)) return { enrollmentCode: m.codeFormat };
  return {};
}

function validateTotp(v: { code: string }) {
  const code = normalizeTotpCode(v.code);
  if (code === '') return { code: messages.auth.mfaVerify.codeRequired };
  if (!isTotpCode(code)) return { code: messages.auth.mfaVerify.codeFormat };
  return {};
}

/** otpauth: のリンクだけを href に使う（他のスキームは使わない） */
function safeOtpauthHref(uri: string): string | undefined {
  return uri.startsWith('otpauth://') ? uri : undefined;
}

/**
 * SCR-03 多要素認証の登録（DES-004・DES-124）
 * 手順0：登録コード → 手順1〜3：QR・キー・確認コード。
 * 秘密のキー・QR は画面の状態（メモリ）にだけ置き、保存領域に残さない。画面を離れたら破棄される。
 */
export function MfaEnrollPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const phone = useIsPhone();

  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [fetching, setFetching] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<ErrorText | null>(null);

  const codeForm = useValidatedForm({ enrollmentCode: '' }, validateEnrollmentCode, 'enroll');
  const confirmForm = useValidatedForm({ code: '' }, validateTotp, 'enroll-confirm');

  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (fetching) return;
    setFormError(null);
    setFetchFailed(false);
    if (!codeForm.validateAll()) return;

    setFetching(true);
    try {
      const result = await apiFetch<MfaEnrollment>('/auth/mfa/enroll', {
        method: 'POST',
        body: { enrollmentCode: normalizeEnrollmentCode(codeForm.values.enrollmentCode) },
      });
      setEnrollment(result);
      codeForm.reset(); // 登録コードを画面に残さない
    } catch (error) {
      if (isApiError(error) && error.code === 'MFA_ENROLLMENT_CODE_INVALID') {
        codeForm.setServerErrors({ enrollmentCode: m.codeInvalid });
        codeForm.focusField('enrollmentCode');
      } else if (isApiError(error) && error.code === 'MFA_ENROLLMENT_CODE_EXPIRED') {
        setFormError({ message: m.codeExpired });
      } else if (isApiError(error) && error.code === 'ACCOUNT_LOCKED') {
        setFormError({ message: messages.auth.mfaVerify.locked });
      } else if (isApiError(error) && error.code === 'MFA_ALREADY_ENROLLED') {
        setFormError({ message: m.alreadyEnrolled });
      } else {
        const text = describeApiError(error);
        setFormError({ ...text, message: `${m.fetchFailed}${text.message}` });
        setFetchFailed(true);
      }
    } finally {
      setFetching(false);
    }
  };

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFormError(null);
    if (!confirmForm.validateAll()) return;

    setBusy(true);
    try {
      const session = await apiFetch<Session>('/auth/mfa/enroll/confirm', {
        method: 'POST',
        body: { code: normalizeTotpCode(confirmForm.values.code) },
      });
      storeSession(queryClient, session);
      notifications.show({ message: m.done, color: 'green' });
      setEnrollment(null);
      void navigate('/', { replace: true });
    } catch (error) {
      setBusy(false);
      if (isApiError(error) && error.code === 'MFA_CODE_INVALID') {
        confirmForm.setServerErrors({ code: m.invalid });
        confirmForm.focusField('code');
      } else if (isApiError(error) && error.code === 'ACCOUNT_LOCKED') {
        setFormError({ message: m.locked });
      } else if (isApiError(error) && error.code === 'MFA_ENROLLMENT_NOT_STARTED') {
        setEnrollment(null);
        setFormError({ message: m.notStarted });
      } else {
        setFormError(describeApiError(error));
      }
    }
  };

  const otpauthHref = enrollment ? safeOtpauthHref(enrollment.otpauthUri) : undefined;

  return (
    <AuthCard wide>
      <PageHeading title={m.title} />
      <Text mb="md">{m.lead}</Text>
      <FormAlert tone="error" error={formError} />

      {enrollment === null ? (
        <section aria-labelledby="enroll-step0">
          <h2 id="enroll-step0" className="step-heading">
            {m.step0}
          </h2>
          <FormErrorSummary items={codeForm.errorList} fieldId={codeForm.fieldId} />
          <form onSubmit={(e) => void start(e)} noValidate aria-busy={fetching}>
            <TextInput
              {...codeForm.fieldProps('enrollmentCode')}
              label={`${m.enrollmentCode}${messages.auth.form.required}`}
              description={m.enrollmentCodeHint}
              name="enrollmentCode"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={24}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              aria-required
              mb="sm"
            />
            {fetching ? <Skeleton height={24} mb="sm" aria-hidden="true" /> : null}
            <Button type="submit" loading={fetching} loaderProps={{ size: 'xs' }}>
              {fetching ? m.nextBusy : fetchFailed ? messages.auth.form.retryFetch : m.next}
            </Button>
          </form>
          <Text size="sm" mt="md">
            {m.enrollmentCodeNote}
          </Text>
        </section>
      ) : (
        <>
          <section aria-labelledby="enroll-step1">
            <h2 id="enroll-step1" className="step-heading">
              {m.step1}
            </h2>
            <Text>{m.step1Body}</Text>
          </section>

          <section aria-labelledby="enroll-step2">
            <h2 id="enroll-step2" className="step-heading">
              {m.step2}
            </h2>
            {phone ? (
              <>
                <Text size="sm" mb="sm">
                  {m.phoneLead}
                </Text>
                {otpauthHref ? (
                  <Button component="a" href={otpauthHref} fullWidth mb="sm">
                    {m.phoneApp}
                  </Button>
                ) : null}
              </>
            ) : (
              <QrCode value={enrollment.otpauthUri} alt={m.qrAlt} fallback={m.qrFailed} />
            )}
            <Text size="sm" mt="sm">
              {m.keyLead}
            </Text>
            <Group gap="sm" align="center" mt="xs">
              <Text component="span" size="sm">
                {m.keyLabel}：
              </Text>
              <code className="secret-key" data-testid="secret-key">
                {groupBy4(enrollment.secret)}
              </code>
              <CopyButton
                value={enrollment.secret}
                label={m.copyKey}
                guidance={messages.auth.form.copyGuidance}
              />
            </Group>
          </section>

          <section aria-labelledby="enroll-step3">
            <h2 id="enroll-step3" className="step-heading">
              {m.step3}
            </h2>
            <FormErrorSummary items={confirmForm.errorList} fieldId={confirmForm.fieldId} />
            <form onSubmit={(e) => void confirm(e)} noValidate>
              <TextInput
                {...confirmForm.fieldProps('code')}
                label={`${m.code}${messages.auth.form.required}`}
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={12}
                aria-required
                mb="sm"
              />
              <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
                {busy ? m.submitting : m.submit}
              </Button>
            </form>
          </section>
        </>
      )}
    </AuthCard>
  );
}
