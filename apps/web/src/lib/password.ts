import { messages } from '../messages';
import { passwordShapeIssues } from '../shared';

const m = messages.auth.password;

/** 長さの数え方は共有の検査（NFKC 後のコードポイント数）と同じ */
export function passwordLength(password: string): number {
  return [...password.normalize('NFKC')].length;
}

export interface PasswordCondition {
  id: 'length' | 'kinds' | 'notId';
  ok: boolean;
  text: string;
}

/** 条件の達成状況（SCR-04・SCR-14 の ✓／✗ 表示）。規則は @app/shared の passwordShapeIssues と同じ。 */
export function passwordConditions(password: string, loginId?: string): PasswordCondition[] {
  const issues = passwordShapeIssues(password, loginId);
  return [
    {
      id: 'length',
      ok: !issues.includes('PASSWORD_TOO_SHORT') && !issues.includes('PASSWORD_TOO_LONG'),
      text: m.condLength,
    },
    { id: 'kinds', ok: !issues.includes('PASSWORD_NEEDS_LETTER_AND_DIGIT'), text: m.condKinds },
    ...(loginId === undefined
      ? []
      : [
          {
            id: 'notId' as const,
            ok: !issues.includes('PASSWORD_SAME_AS_LOGIN_ID'),
            text: m.condNotId,
          },
        ]),
  ];
}

/** 画面での検査の文言（最初の違反）。問題がなければ undefined。 */
export function newPasswordError(password: string, loginId?: string): string | undefined {
  const issues = passwordShapeIssues(password, loginId);
  if (issues.includes('PASSWORD_TOO_SHORT')) return m.tooShort(passwordLength(password));
  if (issues.includes('PASSWORD_TOO_LONG')) return m.tooLong;
  if (issues.includes('PASSWORD_NEEDS_LETTER_AND_DIGIT')) return m.needsKinds;
  if (issues.includes('PASSWORD_SAME_AS_LOGIN_ID')) return m.sameAsId;
  return undefined;
}

/** サーバーの項目単位のコード（errors[].code）に対する文言（設計 7.4）。 */
export function passwordCodeMessage(
  code: string,
  opts: { initial?: boolean; length?: number } = {},
): string | undefined {
  switch (code) {
    case 'PASSWORD_TOO_SHORT':
      return m.tooShort(opts.length ?? 0);
    case 'PASSWORD_TOO_LONG':
      return m.tooLong;
    case 'PASSWORD_NEEDS_LETTER_AND_DIGIT':
      return m.needsKinds;
    case 'PASSWORD_SAME_AS_LOGIN_ID':
      return m.sameAsId;
    case 'PASSWORD_SAME_AS_CURRENT':
      // 初回の変更では「現在＝初期パスワード」なので読み替える（設計 7.4）
      return opts.initial ? m.sameAsInitial : m.sameAsCurrent;
    case 'PASSWORD_TOO_COMMON':
      return m.tooCommon;
    case 'PASSWORD_BREACHED':
      return m.breached;
    default:
      return undefined;
  }
}

// 紛らわしい文字（I l O o 0 1）を除く
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const ALPHABET = LETTERS + DIGITS;

function randomIndex(max: number): number {
  // 偏りを避けるため、範囲に収まらない値は捨てる
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const v = buf[0] ?? 0;
    if (v < limit) return v % max;
  }
}

/** 初期パスワードの自動生成（設計 7.14：16文字の乱数。英字と数字を必ず含む）。 */
export function generatePassword(length = 16): string {
  for (;;) {
    let out = '';
    for (let i = 0; i < length; i += 1) out += ALPHABET[randomIndex(ALPHABET.length)];
    if (/[A-Za-z]/.test(out) && /[0-9]/.test(out)) return out;
  }
}
