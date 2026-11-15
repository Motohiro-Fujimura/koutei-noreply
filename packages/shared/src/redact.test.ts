import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { REDACTED, isSecretKey, redact } from './redact.js';

describe('redact（SEC-019・SEC-041）', () => {
  it('秘密の項目名の値を、入れ子・配列の中でも伏せる', () => {
    const out = redact({
      loginId: 'taro',
      password: 'p@ss',
      body: { newPassword: 'x', list: [{ enrollmentCode: '123456' }, { ok: 1 }] },
      headers: { Cookie: '__Host-sid=abc', 'X-CSRF-Token': 't' },
    });
    expect(out).toEqual({
      loginId: 'taro',
      password: REDACTED,
      body: { newPassword: REDACTED, list: [{ enrollmentCode: REDACTED }, { ok: 1 }] },
      headers: { Cookie: REDACTED, 'X-CSRF-Token': REDACTED },
    });
  });

  it('設計で列挙された項目名（API 9章 7）をすべて伏せる', () => {
    const keys = [
      'password',
      'initialPassword',
      'newPassword',
      'currentPassword',
      'secret',
      'otpauthUri',
      'enrollmentCode',
      'csrfToken',
      'Cookie',
    ];
    for (const k of keys) expect(redact({ [k]: 'v' }), k).toEqual({ [k]: REDACTED });
  });

  it('camelCase・snake_case・ハイフンの違いに関わらず、秘密の列名を伏せる', () => {
    const names = [
      'totpSecretEnc',
      'totp_secret_enc',
      'totpLastStep',
      'mfaEnrollCodeHash',
      'mfa_enroll_code_hash',
      'passwordHash',
      'password_hash',
      'idHash',
      'id_hash',
      'csrf_token',
      'loginKey',
      'login_key',
      'apiKey',
      'hmacKey',
      'accessToken',
      'connectionString',
      'databaseUrl',
      'DATABASE_URL',
      'Set-Cookie',
      'authorization',
    ];
    for (const n of names) expect(isSecretKey(n), n).toBe(true);
  });

  it('schema.prisma の秘密の列は、camelCase でも snake_case でもすべて伏せられる', () => {
    const schema = readFileSync(
      resolve(import.meta.dirname, '../../../apps/api/prisma/schema.prisma'),
      'utf8',
    );
    const secretFields = [...schema.matchAll(/^\s+(\w+)\s+[\w[\]?]+.*$/gm)]
      .map((m) => m[1] as string)
      .filter(
        (f) =>
          /password|secret|hash|totp|enroll|csrf|loginKey|token/i.test(f) &&
          // 日時・発行者などの列（秘密の値そのものではない）は除く
          !/At$|IssuedBy|ById$/.test(f),
      );
    expect(secretFields.length).toBeGreaterThanOrEqual(6);
    for (const f of secretFields) {
      expect(isSecretKey(f), f).toBe(true);
      expect(isSecretKey(f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)), f).toBe(true);
    }
  });

  describe('code が6〜8桁の数字のときは伏せる（SEC-050）', () => {
    // API 4.1 の要求例：#5 POST /auth/mfa/verify・#7 POST /auth/mfa/enroll/confirm・#64 POST /auth/reauth
    const examples: [string, unknown][] = [
      ['#5 /auth/mfa/verify', { code: '123456' }],
      ['#7 /auth/mfa/enroll/confirm', { code: '123456' }],
      ['#64 /auth/reauth', { code: '123456' }],
    ];
    it.each(examples)('%s の要求例の code を伏せる', (_name, body) => {
      expect(redact(body)).toEqual({ code: REDACTED });
      expect(redact({ req: { body } })).toEqual({ req: { body: { code: REDACTED } } });
      expect(JSON.stringify(redact([body]))).not.toContain('123456');
    });

    it('6桁・7桁・8桁の数字（整数も）は伏せ、5桁・9桁・英字まじりは伏せない', () => {
      for (const v of ['000000', '1234567', '12345678', 123456])
        expect(redact({ code: v }), String(v)).toEqual({ code: REDACTED });
      for (const v of ['12345', '123456789', 'VERSION_CONFLICT', '55P03', '23505', '12345a', 12345])
        expect(redact({ code: v }), String(v)).toEqual({ code: v });
    });

    it('項目名の大文字小文字・入れ子・配列でも伏せる。ほかの項目名の数字は対象外', () => {
      expect(redact({ Code: '654321' })).toEqual({ Code: REDACTED });
      expect(redact({ errors: [{ field: 'code', code: '654321' }] })).toEqual({
        errors: [{ field: 'code', code: REDACTED }],
      });
      expect(redact({ postalcode: '1234567', errorCode: '1234567' })).toEqual({
        postalcode: '1234567',
        errorCode: '1234567',
      });
    });
  });

  it('SQLSTATE・エラーコード・通常の項目は伏せない（code を潰さない）', () => {
    const row = {
      code: '55P03',
      errorCode: 'VERSION_CONFLICT',
      requestId: 'r',
      loginId: 'taro',
      status: 409,
      key: 'due_soon_days',
      codeword: 'x',
    };
    expect(redact(row)).toEqual(row);
  });

  it('元のオブジェクトを変更せず、Date や null はそのまま', () => {
    const src = { password: 'a', at: new Date(0), n: null };
    const out = redact(src) as typeof src;
    expect(src.password).toBe('a');
    expect(out.at).toBe(src.at);
    expect(out.n).toBeNull();
  });

  it('深すぎる入れ子は伏せる（無限再帰の防止）', () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(JSON.stringify(redact(deep))).toContain(REDACTED);
  });
});
