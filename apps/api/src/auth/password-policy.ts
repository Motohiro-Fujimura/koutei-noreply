/**
 * パスワードの規則（REQ-006・REQ-058、NFR-008、データ編 2.12(8)）。
 * 形（長さ・英字と数字・ログイン ID と同じ）は共有パッケージ、よく使われる一覧と漏えい照会はここ。
 * 違反は項目単位のコード（PASSWORD_*）で返し、メッセージで条件を具体的に示す。
 */
import { fieldError, passwordShapeIssues, type FieldError, type FieldErrorCode } from '@app/shared';
import { AppError } from '../http/app-error.js';
import { isCommonPassword } from './common-passwords.js';
import { normalizePassword } from './password-hasher.js';
import type { PwnedChecker } from './pwned.js';

export interface PasswordPolicyInput {
  /** エラーの項目名（`newPassword`・`initialPassword`）。 */
  field: string;
  password: string;
  loginId?: string | undefined;
  /** 変更時：現在のパスワード（初期パスワードのままを含む）。 */
  currentPassword?: string | undefined;
}

export interface PasswordPolicy {
  check(input: PasswordPolicyInput): Promise<FieldError[]>;
  /** 違反があれば 400 VALIDATION_FAILED を投げる。 */
  assertAcceptable(input: PasswordPolicyInput): Promise<void>;
}

export function createPasswordPolicy(deps: {
  commonPasswords: ReadonlySet<string>;
  pwned: PwnedChecker;
}): PasswordPolicy {
  async function codes(input: PasswordPolicyInput): Promise<FieldErrorCode[]> {
    const issues = passwordShapeIssues(input.password, input.loginId);
    if (
      input.currentPassword !== undefined &&
      normalizePassword(input.currentPassword) === normalizePassword(input.password)
    ) {
      issues.push('PASSWORD_SAME_AS_CURRENT');
    }
    if (isCommonPassword(deps.commonPasswords, input.password)) issues.push('PASSWORD_TOO_COMMON');
    // 外部への照会は、ほかに違反がなく、一覧にもないときだけ行う（無駄な通信を避ける）。
    if (issues.length === 0 && (await deps.pwned(input.password))) issues.push('PASSWORD_BREACHED');
    return issues;
  }

  const policy: PasswordPolicy = {
    async check(input) {
      return (await codes(input)).map((code) => fieldError(input.field, code));
    },
    async assertAcceptable(input) {
      const errors = await policy.check(input);
      if (errors.length > 0) {
        throw new AppError('VALIDATION_FAILED', {
          detail: `${errors.length} 件の項目を確認してください。`,
          errors,
        });
      }
    },
  };
  return policy;
}
