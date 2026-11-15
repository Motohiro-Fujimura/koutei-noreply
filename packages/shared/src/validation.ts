/**
 * zod の検査結果を、API の項目単位のエラー（errors[]）に変換する（API 2.5・2.6.1）。
 * スキーマ側は、機械判定用のコードを issue のメッセージに入れる。
 * それ以外の issue は種類から推定する。画面でも同じ関数を使える。
 */
import type { ZodError, core } from 'zod';
import { isFieldErrorCode, type FieldError, type FieldErrorCode } from './errors.js';

export const FIELD_ERROR_MESSAGES: Record<FieldErrorCode, string> = {
  REQUIRED: '入力してください',
  INVALID_TYPE: '値の型が正しくありません',
  INVALID_FORMAT: '形式が正しくありません',
  TOO_LONG: '文字数が多すぎます',
  TOO_SHORT: '文字数が足りません',
  OUT_OF_RANGE: '範囲外の値です',
  DECIMAL_SCALE: '小数第2位までで入力してください',
  DATE_ORDER: '終了日は開始日以後の日付にしてください',
  DATETIME_ORDER: '終了日時は開始日時以後にしてください',
  INVALID_REFERENCE: '選択した項目が存在しないか、使えません',
  NOT_A_MEMBER: 'プロジェクトのメンバーではありません',
  USER_INACTIVE: '無効な利用者は指定できません',
  UNKNOWN_FIELD: '未知の項目です',
  DUPLICATE: '同じ値がすでに登録されています',
  ORDER_MISMATCH: '並べ替えの対象が現在の一覧と一致しません',
  PASSWORD_TOO_SHORT: 'パスワードは12文字以上にしてください',
  PASSWORD_TOO_LONG: 'パスワードは128文字以内にしてください',
  PASSWORD_NEEDS_LETTER_AND_DIGIT: 'パスワードには英字と数字をそれぞれ1文字以上含めてください',
  PASSWORD_SAME_AS_LOGIN_ID: 'パスワードをログイン ID と同じにはできません',
  PASSWORD_SAME_AS_CURRENT: '現在のパスワードと同じにはできません',
  PASSWORD_TOO_COMMON: 'よく使われるパスワードのため使えません',
  PASSWORD_BREACHED: '過去に漏えいしたパスワードのため使えません',
};

export function fieldError(field: string, code: FieldErrorCode, message?: string): FieldError {
  return { field, code, message: message ?? FIELD_ERROR_MESSAGES[code] };
}

/** `a.b[0].c` の形（API 2.5 の例：`items[0].version`）。 */
export function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const seg of path) {
    if (typeof seg === 'number') out += `[${seg}]`;
    else out += out === '' ? String(seg) : `.${String(seg)}`;
  }
  return out;
}

function inferCode(issue: core.$ZodIssue): FieldErrorCode {
  if (isFieldErrorCode(issue.message)) return issue.message;
  switch (issue.code) {
    case 'invalid_type':
      return issue.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';
    case 'too_big':
      return issue.origin === 'string' || issue.origin === 'array' ? 'TOO_LONG' : 'OUT_OF_RANGE';
    case 'too_small':
      return issue.origin === 'string' || issue.origin === 'array' ? 'TOO_SHORT' : 'OUT_OF_RANGE';
    default:
      return 'INVALID_FORMAT';
  }
}

export function zodIssuesToFieldErrors(error: ZodError): FieldError[] {
  const out: FieldError[] = [];
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      // 未知のキーはキーごとに1件にする（入力ミスの箇所を示すため）。
      for (const key of issue.keys) {
        out.push(fieldError(formatPath([...issue.path, key]), 'UNKNOWN_FIELD'));
      }
      continue;
    }
    out.push(fieldError(formatPath(issue.path), inferCode(issue)));
  }
  return out;
}
