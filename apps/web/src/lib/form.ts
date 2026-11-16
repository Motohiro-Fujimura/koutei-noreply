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
  const [baseline, setBaseline] = useState<Record<K, string>>(initial);
  const [touched, setTouched] = useState<ReadonlySet<K>>(new Set());
  const [server, setServer] = useState<FieldErrors<K>>({});
  const [submitted, setSubmitted] = useState(false);
  /** 競合の［閉じる］のあと、利用者が変えた項目を他の人も変えていたときの、最新の値（RV2-001 の続き） */
  const [others, setOthers] = useState<Partial<Record<K, string>>>({});

  /** 入力が最初（または最後に reset した）の値から変わっているか。破棄の確認（設計 6.2）に使う */
  const changed = keys.filter((k) => values[k] !== baseline[k]);
  const dirty = changed.length > 0;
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
    /** 比べる基準の値（最初・最後の reset／rebase／adopt の値）。競合の比較表に使う */
    baseline,
    dirty,
    /** 最初（または最後の reset・rebase）の値から変えた項目。PATCH には、この項目だけを送る（RV2-001） */
    changed,
    setValue,
    /** 項目を離れたことにする（反対側の欄の再検査など） */
    blur,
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
    /**
     * 競合のあとの［閉じる］用：変えていない項目は最新の値に置き換え、変えた項目は利用者の入力を残す。
     * 比べる基準（baseline）も最新にする（RV2-001。他の人が変えた項目を、次の保存で上書きしない）。
     */
    rebase: (latest: Record<K, string>) => {
      const both: Partial<Record<K, string>> = {};
      for (const k of keys) {
        // 利用者が変えた項目で、他の人も（基準から）変えていて、値が食い違うもの
        if (values[k] !== baseline[k] && latest[k] !== baseline[k] && latest[k] !== values[k]) {
          both[k] = latest[k];
        }
      }
      setOthers(both);
      setValues((prev) => {
        const next = { ...prev };
        for (const k of keys) if (prev[k] === baseline[k]) next[k] = latest[k];
        return next;
      });
      setBaseline(latest);
      setServer({});
    },
    /** 「他の人も変更しました（最新：…）」を出す項目と、その最新の値。値を最新に合わせると消える */
    othersChanged: Object.fromEntries(
      keys.flatMap((k) =>
        others[k] !== undefined && values[k] !== others[k] ? [[k, others[k]]] : [],
      ),
    ) as Partial<Record<K, string>>,
    /** 競合の［この内容で読み込む］：選んだ内容を入力にし、基準を最新にする（保存はしない） */
    adopt: (nextValues: Record<K, string>, nextBaseline: Record<K, string>) => {
      const both: Partial<Record<K, string>> = {};
      for (const k of keys) {
        if (
          nextValues[k] !== nextBaseline[k] &&
          values[k] !== baseline[k] &&
          nextBaseline[k] !== baseline[k]
        ) {
          both[k] = nextBaseline[k];
        }
      }
      setOthers(both);
      setValues(nextValues);
      setBaseline(nextBaseline);
      setServer({});
    },
    reset: (next: Record<K, string> = initial) => {
      setOthers({});
      setValues(next);
      setBaseline(next);
      setTouched(new Set());
      setServer({});
      setSubmitted(false);
    },
  };
}
