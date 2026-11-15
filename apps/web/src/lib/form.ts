import { messages } from '../messages';
import { useState } from 'react';

export type FieldErrors<K extends string> = Partial<Record<K, string>>;

export interface FormErrorItem<K extends string> {
  field: K;
  message: string;
}

/**
 * 入力チェックの規則（設計 6.2）をまとめたフォームの状態。
 * - 入力欄を離れたとき（blur）に1回検査し、誤りが出た後は入力のたびに再検査する。
 * - 送信ボタンは無効にしない。押した後に理由を見せ、最初の誤りへ焦点を移す。
 * - サーバーが返した項目ごとの誤りは、その項目を直すまで表示する。
 */
export function useValidatedForm<K extends string>(
  initial: Record<K, string>,
  validate: (values: Record<K, string>) => FieldErrors<K>,
  idPrefix: string,
) {
  const keys = Object.keys(initial) as K[];
  const [values, setValues] = useState<Record<K, string>>(initial);
  const [touched, setTouched] = useState<ReadonlySet<K>>(new Set());
  const [server, setServer] = useState<FieldErrors<K>>({});
  const [submitted, setSubmitted] = useState(false);

  const local = validate(values);
  const errors: FieldErrors<K> = {};
  for (const k of keys) {
    const message = server[k] ?? (touched.has(k) ? local[k] : undefined);
    if (message) errors[k] = message;
  }
  const errorList: FormErrorItem<K>[] = keys.flatMap((k) =>
    errors[k] ? [{ field: k, message: errors[k] }] : [],
  );

  const fieldId = (k: string) => `${idPrefix}-${k}`;
  const focusField = (k: K) => document.getElementById(fieldId(k))?.focus();

  const setValue = (k: K, value: string) => {
    setValues((prev) => ({ ...prev, [k]: value }));
    setServer((prev) => {
      if (!prev[k]) return prev;
      const next = { ...prev };
      delete next[k];
      return next;
    });
  };

  const blur = (k: K) => setTouched((prev) => (prev.has(k) ? prev : new Set(prev).add(k)));

  /** 送信前の検査。誤りがあれば最初の誤りへ焦点を移して false を返す。 */
  const validateAll = (): boolean => {
    setTouched(new Set(keys));
    setSubmitted(true);
    const first = keys.find((k) => local[k]);
    if (first) {
      // 描画の後に焦点を移す（誤りの文が項目に結びついてから）
      window.setTimeout(() => focusField(first), 0);
      return false;
    }
    return true;
  };

  const fieldProps = (k: K) => ({
    id: fieldId(k),
    value: values[k],
    error: errors[k] ? `${messages.auth.form.errorMark}${errors[k]}` : undefined,
    onChange: (e: { currentTarget: { value: string } }) => setValue(k, e.currentTarget.value),
    onBlur: () => blur(k),
  });

  return {
    values,
    setValue,
    errors,
    errorList: submitted ? errorList : ([] as FormErrorItem<K>[]),
    fieldId,
    focusField,
    fieldProps,
    validateAll,
    /** 値を空にし、その項目の誤り表示を消す（例：ログイン失敗後のパスワード欄） */
    clearField: (k: K) => {
      setValues((prev) => ({ ...prev, [k]: '' }));
      setTouched((prev) => {
        const next = new Set(prev);
        next.delete(k);
        return next;
      });
      setServer((prev) => ({ ...prev, [k]: undefined }));
      setSubmitted(false);
    },
    setServerErrors: (e: FieldErrors<K>) => {
      setServer(e);
      setSubmitted(true);
    },
    reset: (next: Record<K, string> = initial) => {
      setValues(next);
      setTouched(new Set());
      setServer({});
      setSubmitted(false);
    },
  };
}
