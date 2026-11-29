import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  changePasswordRequestSchema,
  createUserRequestSchema,
  enrollRequestSchema,
  isUuid,
  loginRequestSchema,
  passwordResetRequestSchema,
  sessionSchema,
  totpCodeRequestSchema,
  updateUserRequestSchema,
  userSchema,
  userWithEnrollmentCodeSchema,
  versionRequestSchema,
} from './auth.js';
import { zodIssuesToFieldErrors } from './validation.js';

/** 検査に失敗したときの { 項目: コード } の一覧（成功なら null）。 */
function codes(schema: ZodType, value: unknown): Record<string, string> | null {
  const r = schema.safeParse(value);
  if (r.success) return null;
  return Object.fromEntries(zodIssuesToFieldErrors(r.error).map((e) => [e.field, e.code]));
}

describe('ログイン・パスワード変更の入力（API 4.1 #1・#4）', () => {
  it('ログイン：ID は前後の空白を除く。パスワードは加工しない（空白もそのまま照合に使う）', () => {
    expect(loginRequestSchema.parse({ loginId: '  Taro  ', password: ' pw ' })).toEqual({
      loginId: 'Taro',
      password: ' pw ',
    });
  });

  it('ログイン：形式の検査はしない（ID の有無を推測させない）。空・長すぎる・型違い・未知のキーだけ拒否', () => {
    expect(loginRequestSchema.safeParse({ loginId: 'A!', password: 'x' }).success).toBe(true);
    expect(codes(loginRequestSchema, { loginId: '', password: '' })).toEqual({
      loginId: 'REQUIRED',
      password: 'REQUIRED',
    });
    expect(codes(loginRequestSchema, { loginId: '   ', password: 'x' })).toEqual({
      loginId: 'REQUIRED',
    });
    expect(codes(loginRequestSchema, { loginId: 'a'.repeat(1025), password: 'x' })).toEqual({
      loginId: 'TOO_LONG',
    });
    expect(codes(loginRequestSchema, { loginId: 'a', password: 'p'.repeat(1025) })).toEqual({
      password: 'TOO_LONG',
    });
    expect(loginRequestSchema.safeParse({ loginId: 'a', password: 'p'.repeat(1024) }).success).toBe(
      true,
    );
    expect(codes(loginRequestSchema, { loginId: 1, password: 'x', extra: 1 })).toEqual({
      loginId: 'INVALID_TYPE',
      extra: 'UNKNOWN_FIELD',
    });
    expect(codes(loginRequestSchema, {})).toEqual({ loginId: 'REQUIRED', password: 'REQUIRED' });
  });

  it('ログイン：trim の後に残る制御文字（NUL・C0・LF・タブ・DEL・C1。先頭の NUL・C1 を含む）は INVALID_FORMAT（BUG-011）。前後の空白（タブ・改行）は除く', () => {
    for (const id of [
      'nul\u0000x',
      '\u0000',
      '\u0000x', // 先頭の NUL・C1 は trim で除かれない（RVF-090）
      '\u0085x',
      'a\u0000',
      `${'a'.repeat(1025)}\u0000`, // 長すぎて制御文字も含むときは INVALID_FORMAT が先（requiredText と同じ順。RVF-087）
      'bel\u0007x',
      'lf\nx',
      'cr\rx',
      'tab\tx',
      'del\u007Fx',
      'c1\u0085x',
      'c1\u009Fx',
    ]) {
      expect(codes(loginRequestSchema, { loginId: id, password: 'x' }), JSON.stringify(id)).toEqual(
        { loginId: 'INVALID_FORMAT' },
      );
    }
    // 前後の空白（タブ・改行を含む）は trim で除かれ、従来どおり受け付ける
    expect(loginRequestSchema.parse({ loginId: '\tTaro\n', password: 'x' }).loginId).toBe('Taro');
    // パスワードは加工も拒否もしない（DB に渡さず、照合だけに使う）
    expect(loginRequestSchema.safeParse({ loginId: 'a', password: 'p\u0000w' }).success).toBe(true);
    // 制御文字でない記号・全角は従来どおり通す（形式は検査しない）
    expect(loginRequestSchema.safeParse({ loginId: 'Ｔａｒｏ　!', password: 'x' }).success).toBe(
      true,
    );
  });

  it('パスワード変更：両方必須。新しいパスワードの規則はここでは見ない（サーバーが PASSWORD_* で返す）', () => {
    expect(
      changePasswordRequestSchema.safeParse({ currentPassword: 'a', newPassword: 'b' }).success,
    ).toBe(true);
    expect(codes(changePasswordRequestSchema, { currentPassword: 'a' })).toEqual({
      newPassword: 'REQUIRED',
    });
  });
});

describe('TOTP のコード・登録コード（#5・#6・#7・#64）', () => {
  it('コードは6桁の数字だけ', () => {
    expect(totpCodeRequestSchema.safeParse({ code: '123456' }).success).toBe(true);
    expect(totpCodeRequestSchema.safeParse({ code: '000000' }).success).toBe(true);
    for (const code of ['12345', '1234567', 'abcdef', ' 123456', '12345a', '１２３４５６']) {
      expect(codes(totpCodeRequestSchema, { code }), code).toEqual({ code: 'INVALID_FORMAT' });
    }
    expect(codes(totpCodeRequestSchema, { code: '' })).toEqual({ code: 'REQUIRED' });
    expect(codes(totpCodeRequestSchema, { code: 123456 })).toEqual({ code: 'INVALID_TYPE' });
    expect(codes(totpCodeRequestSchema, {})).toEqual({ code: 'REQUIRED' });
    expect(codes(totpCodeRequestSchema, { code: '123456', x: 1 })).toEqual({ x: 'UNKNOWN_FIELD' });
  });

  it('登録コード：必須・64文字まで（空白・ハイフンはサーバーが無視する）', () => {
    expect(enrollRequestSchema.safeParse({ enrollmentCode: 'ABCD-2345-EFGH-6789' }).success).toBe(
      true,
    );
    expect(codes(enrollRequestSchema, {})).toEqual({ enrollmentCode: 'REQUIRED' });
    expect(codes(enrollRequestSchema, { enrollmentCode: '' })).toEqual({
      enrollmentCode: 'REQUIRED',
    });
    expect(codes(enrollRequestSchema, { enrollmentCode: 'a'.repeat(65) })).toEqual({
      enrollmentCode: 'TOO_LONG',
    });
  });
});

describe('ユーザー管理の入力（API 4.2）', () => {
  const valid = {
    loginId: 'Taro-01',
    displayName: 'ＴＡＲＯ 山田',
    role: 'member',
    initialPassword: 'x',
  };

  it('登録：ログイン ID は小文字に、表示名は NFKC に正規化する', () => {
    expect(createUserRequestSchema.parse(valid)).toEqual({
      loginId: 'taro-01',
      displayName: 'TARO 山田',
      role: 'member',
      initialPassword: 'x',
    });
  });

  it('登録：ID の形式・表示名・権限・未知のキーの違反は項目ごとのコード', () => {
    expect(codes(createUserRequestSchema, { ...valid, loginId: 'A!' })).toEqual({
      loginId: 'INVALID_FORMAT',
    });
    expect(codes(createUserRequestSchema, { ...valid, loginId: 'ab' })).toEqual({
      loginId: 'INVALID_FORMAT',
    });
    expect(codes(createUserRequestSchema, { ...valid, displayName: '' })).toEqual({
      displayName: 'REQUIRED',
    });
    expect(codes(createUserRequestSchema, { ...valid, displayName: 'a'.repeat(51) })).toEqual({
      displayName: 'TOO_LONG',
    });
    expect(codes(createUserRequestSchema, { ...valid, displayName: '匿名化済み-0001' })).toEqual({
      displayName: 'INVALID_FORMAT',
    });
    expect(codes(createUserRequestSchema, { ...valid, role: 'root' })).toEqual({
      role: 'INVALID_FORMAT',
    });
    expect(codes(createUserRequestSchema, { ...valid, initialPassword: undefined })).toEqual({
      initialPassword: 'REQUIRED',
    });
    expect(codes(createUserRequestSchema, { ...valid, extra: 1 })).toEqual({
      extra: 'UNKNOWN_FIELD',
    });
    for (const role of ['admin', 'member', 'viewer']) {
      expect(createUserRequestSchema.safeParse({ ...valid, role }).success, role).toBe(true);
    }
  });

  it('更新：version 必須、表示名・権限は省略可（省略＝変更なし）', () => {
    expect(updateUserRequestSchema.parse({ version: 3 })).toEqual({ version: 3 });
    expect(
      updateUserRequestSchema.parse({ version: 1, role: 'viewer', displayName: ' x ' }),
    ).toEqual({
      version: 1,
      role: 'viewer',
      displayName: 'x',
    });
    expect(codes(updateUserRequestSchema, { displayName: 'x' })).toEqual({ version: 'REQUIRED' });
    expect(codes(updateUserRequestSchema, { version: 0 })).toEqual({ version: 'OUT_OF_RANGE' });
    expect(codes(updateUserRequestSchema, { version: 1.5 })).toEqual({ version: 'INVALID_TYPE' });
    expect(codes(updateUserRequestSchema, { version: '1' })).toEqual({ version: 'INVALID_TYPE' });
    expect(codes(updateUserRequestSchema, { version: 1, displayName: null })).toEqual({
      displayName: 'INVALID_TYPE',
    });
  });

  it('無効化・再有効化・第二要素の初期化・匿名化：{ version } だけ。パスワード再設定は version と初期パスワード', () => {
    expect(versionRequestSchema.safeParse({ version: 1 }).success).toBe(true);
    expect(codes(versionRequestSchema, {})).toEqual({ version: 'REQUIRED' });
    expect(codes(versionRequestSchema, { version: 1, force: true })).toEqual({
      force: 'UNKNOWN_FIELD',
    });
    expect(passwordResetRequestSchema.safeParse({ version: 1, initialPassword: 'x' }).success).toBe(
      true,
    );
    expect(codes(passwordResetRequestSchema, { version: 1 })).toEqual({
      initialPassword: 'REQUIRED',
    });
  });

  it('パスの ID：UUID でなければ false（呼び出し側が 404 にする）', () => {
    expect(isUuid('0b7e9a4e-2f2c-4b6f-9d0a-6f0f1f1b7a11')).toBe(true);
    for (const v of ['', 'abc', '0b7e9a4e2f2c4b6f9d0a6f0f1f1b7a11', '../etc/passwd', 'directory']) {
      expect(isUuid(v), v).toBe(false);
    }
  });
});

describe('応答のスキーマ', () => {
  const user = {
    id: 'u1',
    loginId: 'taro',
    displayName: '太郎',
    role: 'admin',
    isActive: true,
    mustChangePassword: false,
    initialPasswordExpiresAt: null,
    mfaEnrolled: true,
    mfaEnrollCodeExpiresAt: null,
    anonymizedAt: null,
    createdAt: '2026-11-15T09:00:00+09:00',
    updatedAt: '2026-11-15T09:00:00+09:00',
    version: 2,
  };

  it('User：設計の形（パスワードのハッシュ・TOTP の秘密のキーを持たない）', () => {
    expect(userSchema.parse(user)).toEqual(user);
    expect(Object.keys(userSchema.shape).join(',')).not.toMatch(/hash|secret|totp/i);
    expect(
      userWithEnrollmentCodeSchema.parse({ ...user, enrollmentCode: 'ABCD2345EFGH6789' })
        .enrollmentCode,
    ).toBe('ABCD2345EFGH6789');
  });

  it('Session：状態・無操作の失効秒数（3600）・日時・cursor', () => {
    const s = {
      user: { id: 'u1', loginId: 'taro', displayName: '太郎', role: 'member' },
      state: 'ok',
      csrfToken: 't',
      idleTimeoutSeconds: 3600,
      idleExpiresAt: '2026-11-15T10:00:00+09:00',
      absoluteExpiresAt: '2026-11-15T21:00:00+09:00',
      cursor: 0,
    };
    expect(sessionSchema.parse(s)).toEqual(s);
    expect(sessionSchema.safeParse({ ...s, state: 'unknown' }).success).toBe(false);
    expect(sessionSchema.safeParse({ ...s, idleTimeoutSeconds: 60 }).success).toBe(false);
  });
});
