/**
 * ログ・監査ログの detail から秘密の値を伏せる（SEC-019、SEC-041、RV0-003、DES-042）。
 * 項目名で一律に伏せる方式。値の中身で判断しない（判断漏れを避けるため）。
 *
 * 項目名は「小文字にして英数字以外を除いた形」に、下の語のどれかが含まれるかで判定する。
 * camelCase（totpSecretEnc）・snake_case（password_hash）・ハイフン（x-csrf-token）を同じに扱い、
 * スキーマに今後足す秘密の列（…Hash・…Secret など）も、名前の付け方で自動的に覆われる。
 *
 * `code` は原則として伏せない。SQLSTATE・エラーコード（`err.code`・`errorCode`）が読めなくなるため。
 * ただし API は TOTP の6桁を `code` という項目で送る（#5・#7・#64）ため、`code` の値が6〜8桁の数字だけの
 * ときは伏せる（SEC-050。エラーコードは英大文字と `_`、SQLSTATE は5文字で、数字だけの6〜8桁とは区別できる）。
 * 登録コードは `enrollmentCode` のように、秘密とわかる名前にする。
 */

/** 正規化した項目名に含まれていたら伏せる語（小文字・英数字のみ）。 */
export const SECRET_NAME_PARTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'hash',
  'totp',
  'otpauth',
  'enroll',
  'cookie',
  'authorization',
  'csrf',
  'sessionid',
  'apikey',
  'hmackey',
  'privatekey',
  'secretkey',
  'loginkey',
  'connectionstring',
  'databaseurl',
  'credential',
] as const;

export const REDACTED = '[REDACTED]';

const MAX_DEPTH = 8;

function normalizeName(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function isSecretKey(key: string): boolean {
  const n = normalizeName(key);
  return SECRET_NAME_PARTS.some((part) => n.includes(part));
}

const ONE_TIME_CODE_VALUE = /^\d{6,8}$/;

/** TOTP のコードを `code` の名前で送る API のため、値が6〜8桁の数字（文字列・整数）なら秘密とみなす（SEC-050）。 */
export function isOneTimeCodeEntry(key: string, value: unknown): boolean {
  if (normalizeName(key) !== 'code') return false;
  if (typeof value === 'string') return ONE_TIME_CODE_VALUE.test(value);
  return (
    typeof value === 'number' && Number.isInteger(value) && ONE_TIME_CODE_VALUE.test(String(value))
  );
}

/** 値を深く走査し、秘密の項目名の値を `[REDACTED]` に置き換えた複製を返す。 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) || isOneTimeCodeEntry(k, v) ? REDACTED : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}
