/**
 * 認証・ユーザー管理 API の入出力のスキーマ（API 4.1・4.2、DES-054・055）。
 * 画面とサーバーで共有する。入力の違反は issue のメッセージに機械判定用のコードを入れる（schemas.ts と同じ方針）。
 */
import { z } from 'zod';
import { SESSION_LIMITS, SESSION_STATES, USER_ROLES } from './constants.js';
import type { FieldErrorCode } from './errors.js';
import {
  displayNameSchema,
  hasControlChars,
  loginIdSchema,
  userRoleSchema,
  uuidSchema,
  versionSchema,
} from './schemas.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

/** ログイン前の入力は形式を細かく検査しない（ID の有無を推測させないため。長さの上限と、loginId の制御文字だけ〔BUG-011〕）。 */
const MAX_CREDENTIAL_INPUT = 1_024;

const secretText = z
  .string({ error: typeError })
  .min(1, { error: 'REQUIRED' })
  .max(MAX_CREDENTIAL_INPUT, { error: 'TOO_LONG' });

// ---- リクエスト ----

/**
 * #1 POST /auth/login。形式の検査（ID の形式など）はせず、照合の失敗は LOGIN_FAILED にまとめる。
 * ただし制御文字（NUL など）を含む ID は INVALID_FORMAT（BUG-011：NUL は DB の検索で 22021 の 500 になる。
 * 登録できる ID は制御文字を含まないので、断っても ID の有無は分からない）。
 */
export const loginRequestSchema = z.strictObject({
  loginId: z
    .string({ error: typeError })
    .transform((s) => s.trim())
    .pipe(
      z.string().superRefine((s, ctx) => {
        if (s === '') ctx.addIssue({ code: 'custom', message: 'REQUIRED', input: s });
        // 順番は requiredText と同じ（空 → 使えない文字 → 長さ）。
        else if (hasControlChars(s)) {
          ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
        } else if (s.length > MAX_CREDENTIAL_INPUT) {
          ctx.addIssue({ code: 'custom', message: 'TOO_LONG', input: s });
        }
      }),
    ),
  password: secretText,
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** #4 POST /auth/password。新しいパスワードの規則は、サーバーが PASSWORD_* で個別に返す。 */
export const changePasswordRequestSchema = z.strictObject({
  currentPassword: secretText,
  newPassword: secretText,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

/** #5・#7・#64 の TOTP の6桁。 */
export const totpCodeRequestSchema = z.strictObject({
  code: z.string({ error: typeError }).superRefine((s, ctx) => {
    if (s === '') ctx.addIssue({ code: 'custom', message: 'REQUIRED', input: s });
    else if (!/^\d{6}$/.test(s))
      ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
  }),
});
export type TotpCodeRequest = z.infer<typeof totpCodeRequestSchema>;

/** #6 POST /auth/mfa/enroll。前後の空白・ハイフンは無視する（照合はサーバーで正規化）。 */
export const enrollRequestSchema = z.strictObject({
  enrollmentCode: z
    .string({ error: typeError })
    .min(1, { error: 'REQUIRED' })
    .max(64, { error: 'TOO_LONG' }),
});
export type EnrollRequest = z.infer<typeof enrollRequestSchema>;

/** 初期パスワード（管理者が設定する。規則はサーバーが PASSWORD_* で返す）。 */
const initialPasswordSchema = secretText;

/** #10 POST /users。 */
export const createUserRequestSchema = z.strictObject({
  loginId: loginIdSchema,
  displayName: displayNameSchema,
  role: userRoleSchema,
  initialPassword: initialPasswordSchema,
});
export type CreateUserRequest = z.infer<typeof createUserRequestSchema>;

/** #12 PATCH /users/{id}。省略＝変更なし（API 2.1）。 */
export const updateUserRequestSchema = z.strictObject({
  version: versionSchema,
  displayName: displayNameSchema.optional(),
  role: userRoleSchema.optional(),
});
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

/** #13・#14・#16・#17 の `{ version }`。 */
export const versionRequestSchema = z.strictObject({ version: versionSchema });
export type VersionRequest = z.infer<typeof versionRequestSchema>;

/** #15 POST /users/{id}/password-reset。 */
export const passwordResetRequestSchema = z.strictObject({
  version: versionSchema,
  initialPassword: initialPasswordSchema,
});
export type PasswordResetRequest = z.infer<typeof passwordResetRequestSchema>;

/** パスの `{id}`。UUID でなければ 404（API 2.1）なので、呼び出し側が検査結果で NOT_FOUND にする。 */
export function isUuid(value: string): boolean {
  return uuidSchema.safeParse(value).success;
}

// ---- レスポンス ----

export const sessionStateSchema = z.enum(SESSION_STATES);

/** API 4.1 #1 の Session。 */
export const sessionSchema = z.object({
  user: z.object({
    id: z.string(),
    loginId: z.string(),
    displayName: z.string(),
    role: z.enum(USER_ROLES),
  }),
  state: sessionStateSchema,
  csrfToken: z.string(),
  idleTimeoutSeconds: z.literal(SESSION_LIMITS.idleTimeoutSeconds),
  idleExpiresAt: z.string(),
  absoluteExpiresAt: z.string(),
  cursor: z.number().int(),
});
export type Session = z.infer<typeof sessionSchema>;

/** API 4.2 の User。パスワードのハッシュ・TOTP の秘密は含めない（NFR-019）。 */
export const userSchema = z.object({
  id: z.string(),
  loginId: z.string(),
  displayName: z.string(),
  role: z.enum(USER_ROLES),
  isActive: z.boolean(),
  mustChangePassword: z.boolean(),
  initialPasswordExpiresAt: z.string().nullable(),
  mfaEnrolled: z.boolean(),
  mfaEnrollCodeExpiresAt: z.string().nullable(),
  anonymizedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  version: z.number().int(),
});
export type User = z.infer<typeof userSchema>;

/** 登録コードは1度だけ返る（#10・#12・#16）。 */
export const userWithEnrollmentCodeSchema = userSchema.extend({
  enrollmentCode: z.string().optional(),
});
export type UserWithEnrollmentCode = z.infer<typeof userWithEnrollmentCodeSchema>;

/** #64 の応答。 */
export const reauthResponseSchema = z.object({ reauthExpiresAt: z.string() });
export type ReauthResponse = z.infer<typeof reauthResponseSchema>;

/** #6 の応答（API 4.1）。 */
export const mfaEnrollmentSchema = z.object({
  otpauthUri: z.string(),
  secret: z.string(),
  issuer: z.string(),
  accountName: z.string(),
});
export type MfaEnrollment = z.infer<typeof mfaEnrollmentSchema>;

/** #18 の名簿。 */
export const directoryEntrySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  isActive: z.boolean(),
});
export type DirectoryEntry = z.infer<typeof directoryEntrySchema>;
