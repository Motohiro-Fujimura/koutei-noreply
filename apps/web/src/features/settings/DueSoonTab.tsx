import { Button, Group, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { apiFetch } from '../../api/client';
import { isApiError, type ApiError } from '../../api/problem';
import { ConflictDialog } from '../../components/ConflictDialog';
import { FormAlert } from '../../components/FormAlert';
import { OthersChangedNote } from '../../components/OthersChangedNote';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { messages } from '../../messages';
import { DUE_SOON_DAYS } from '../../shared';
import type { DueSoonDays, SettingsResponse } from '../../shared';
import { fetchSettings, SETTINGS_KEY } from './api';

const t = messages.settings.dueSoon;
const c = messages.settings.common;

/** 全角の数字・記号は半角に直して受け付ける（設計 5.12） */
function parseDays(text: string): number | null {
  const n = text.normalize('NFKC').trim();
  if (!/^\d+$/.test(n)) return null;
  const v = Number(n);
  return v >= DUE_SOON_DAYS.min && v <= DUE_SOON_DAYS.max ? v : null;
}

/** `11/14`（today は yyyy-mm-dd） */
function monthDay(date: Date): string {
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}

/** SCR-15 の期限間近タブ（設計 7.15.3）。0〜14の整数。例の文は入力に合わせてその場で変える。 */
export function DueSoonTab({
  value,
  version,
  today,
  onDirtyChange,
}: {
  value: number;
  version: number;
  /** サーバーの今日（yyyy-mm-dd） */
  today: string;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [text, setText] = useState(String(value));
  const [baseValue, setBaseValue] = useState(value);
  // 利用者が見た値の版番号。保存はこの版番号で送る（他の人が変えていれば 409。RV2-001）
  const [baseVersion, setBaseVersion] = useState(version);
  // ［閉じる］のあと、入力を残した値を他の人も変えていたときの最新の値（上書きの注意を出す）
  const [othersValue, setOthersValue] = useState<number | null>(null);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [formError, setFormError] = useState<ErrorText | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<ApiError | null>(null);

  const dirty = text !== String(baseValue);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // 最新の値が変わったとき、入力に変更がなければ置き換える
  if ((value !== baseValue || version !== baseVersion) && !dirty) {
    setBaseValue(value);
    setBaseVersion(version);
    setText(String(value));
  }

  const parsed = parseDays(text);
  const localError = parsed === null ? t.invalid : null;
  const error = serverError ?? (touched ? localError : null);

  const base = new Date(`${today}T00:00:00Z`);
  const example =
    parsed === null
      ? ''
      : t.example(parsed, monthDay(base), monthDay(new Date(base.getTime() + parsed * 86_400_000)));

  const step = (delta: number) => {
    const cur = parseDays(text) ?? baseValue;
    const next = Math.min(DUE_SOON_DAYS.max, Math.max(DUE_SOON_DAYS.min, cur + delta));
    setText(String(next));
    setServerError(null);
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTouched(true);
    setFormError(null);
    if (parsed === null) {
      document.getElementById('due-soon-days')?.focus();
      return;
    }
    setBusy(true);
    try {
      // 版番号は、利用者が見た値のもの（保存の前に他の管理者が変えていれば 409）
      const saved = await apiFetch<DueSoonDays>('/settings/due-soon-days', {
        method: 'PATCH',
        body: { version: baseVersion, value: parsed },
      });
      // 保存の応答を設定のキャッシュへ書く。取り直しの失敗は、保存の成否とは別に扱う（RV2-009）
      queryClient.setQueryData<SettingsResponse>(SETTINGS_KEY, (prev) =>
        prev ? { ...prev, dueSoonDays: { value: saved.value, version: saved.version } } : prev,
      );
      setOthersValue(null);
      setBaseValue(saved.value);
      setBaseVersion(saved.version);
      setText(String(saved.value));
      setTouched(false);
      notifications.show({ message: c.saved, color: 'green' });
      void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY }).catch(() => undefined);
    } catch (err) {
      if (isApiError(err) && err.code === 'VERSION_CONFLICT') setConflict(err);
      else if (isApiError(err) && err.code === 'VALIDATION_FAILED') setServerError(t.invalid);
      else setFormError(describeApiError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} noValidate>
      <FormAlert tone="error" error={formError} />
      <Text fw={700} mb="xs">
        {t.heading}
      </Text>
      <Group align="flex-end" gap="xs">
        <Button
          type="button"
          variant="default"
          aria-label={t.minus}
          disabled={busy}
          onClick={() => step(-1)}
        >
          −
        </Button>
        <TextInput
          id="due-soon-days"
          label={t.label}
          inputMode="numeric"
          value={text}
          error={error ? `${messages.auth.form.errorMark}${error}` : undefined}
          onChange={(e) => {
            setText(e.currentTarget.value);
            setServerError(null);
          }}
          onBlur={() => setTouched(true)}
          autoComplete="off"
          w={90}
        />
        <Button
          type="button"
          variant="default"
          aria-label={t.plus}
          disabled={busy}
          onClick={() => step(1)}
        >
          ＋
        </Button>
        <Text component="span" pb={6}>
          {t.suffix}
        </Text>
      </Group>
      {othersValue !== null && String(othersValue) !== text ? (
        <OthersChangedNote latest={`${othersValue}日`} />
      ) : null}
      <Text size="sm" mt="sm" role="status">
        {example}
      </Text>
      <Group mt="lg" gap="sm" align="center">
        <Button type="submit" loading={busy} loaderProps={{ size: 'xs' }}>
          {busy ? c.saving : c.save}
        </Button>
        {dirty ? (
          <Text size="sm" role="status">
            {c.unsaved}
          </Text>
        ) : null}
      </Group>
      {conflict ? (
        <ConflictDialog
          conflict={conflict.conflict}
          what={c.conflictWhat}
          operation={c.conflictOp}
          keepHint
          onReload={() => {
            setConflict(null);
            setServerError(null);
            setOthersValue(null);
            void fetchSettings(queryClient)
              .then((s) => {
                setBaseValue(s.dueSoonDays.value);
                setBaseVersion(s.dueSoonDays.version);
                setText(String(s.dueSoonDays.value));
              })
              .catch(() => setFormError({ message: c.reloadFailed }));
          }}
          onClose={() => {
            // 入力は残し、基準（値と版番号）を最新にする。変えていなければ最新の値になる（RV2-001）
            setConflict(null);
            void fetchSettings(queryClient)
              .then((s) => {
                if (!dirty) setText(String(s.dueSoonDays.value));
                else if (s.dueSoonDays.value !== baseValue && s.dueSoonDays.value !== parsed) {
                  setOthersValue(s.dueSoonDays.value);
                }
                setBaseValue(s.dueSoonDays.value);
                setBaseVersion(s.dueSoonDays.version);
              })
              .catch(() => setFormError({ message: c.reloadFailed }));
          }}
        />
      ) : null}
    </form>
  );
}
