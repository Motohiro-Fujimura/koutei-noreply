import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ERROR_CODES,
  ERROR_DEFS,
  FIELD_ERROR_CODES,
  isErrorCode,
  problemDetailsSchema,
  problemTypeOf,
  statusOf,
} from './errors.js';
import { FIELD_ERROR_MESSAGES, formatPath, zodIssuesToFieldErrors } from './validation.js';

describe('エラーコード一覧（API 2.6）', () => {
  it('設計の全コード＋PAYLOAD_TOO_LARGE（45個）がそろっている', () => {
    expect(ERROR_CODES).toHaveLength(45);
  });
  it('ADR-009 の状態コード表と一致する代表例', () => {
    expect(statusOf('VALIDATION_FAILED')).toBe(400);
    expect(statusOf('LOGIN_FAILED')).toBe(401);
    expect(statusOf('FORBIDDEN')).toBe(403);
    expect(statusOf('NOT_FOUND')).toBe(404);
    expect(statusOf('VERSION_CONFLICT')).toBe(409);
    // 設計の訂正 P-4：アーカイブ中は 403 ではなく 409。
    expect(statusOf('PROJECT_ARCHIVED')).toBe(409);
    expect(statusOf('FILE_TOO_LARGE')).toBe(413);
    expect(statusOf('RATE_LIMITED')).toBe(429);
    expect(statusOf('INTERNAL_ERROR')).toBe(500);
    expect(statusOf('MAINTENANCE')).toBe(503);
    expect(statusOf('SERVICE_BUSY')).toBe(503);
  });
  it('title は日本語で、内部情報（SQL・パス）を含まない', () => {
    for (const def of Object.values(ERROR_DEFS)) {
      expect(def.title).toMatch(/[぀-ヿ一-鿿]/);
      expect(def.title).not.toMatch(/SELECT|INSERT|\/|\\|Error:/i);
    }
  });
  it('type は /problems/<小文字ハイフン区切り>', () => {
    expect(problemTypeOf('VALIDATION_FAILED')).toBe('/problems/validation-failed');
    expect(problemTypeOf('MFA_ENROLLMENT_CODE_EXPIRED')).toBe(
      '/problems/mfa-enrollment-code-expired',
    );
  });
  it('isErrorCode は継承プロパティ名を受け付けない', () => {
    expect(isErrorCode('NOT_FOUND')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode(404)).toBe(false);
  });
  it('項目単位のコードにはすべてメッセージがある', () => {
    for (const code of FIELD_ERROR_CODES) expect(FIELD_ERROR_MESSAGES[code]).toBeTruthy();
  });
});

describe('problemDetailsSchema', () => {
  it('API 2.5 の例の形を受け付ける', () => {
    const r = problemDetailsSchema.safeParse({
      type: '/problems/validation-failed',
      title: '入力内容に誤りがあります',
      status: 400,
      detail: '2 件の項目を確認してください。',
      instance: '/api/v1/tasks',
      code: 'VALIDATION_FAILED',
      requestId: '0b7e9a4e-2f2c-4b6f-9d0a-6f0f1f1b7a11',
      errors: [{ field: 'plannedEndDate', code: 'DATE_ORDER', message: 'x' }],
    });
    expect(r.success).toBe(true);
  });
  it('#59 の拡張 errorCount（整数）・errorsTruncated（真偽）を任意の項目として読む。型が違えば拒否', () => {
    const base = {
      type: 't',
      title: 't',
      status: 400,
      requestId: 'r',
      code: 'CSV_VALIDATION_FAILED',
    };
    const ok = problemDetailsSchema.parse({ ...base, errorCount: 12000, errorsTruncated: true });
    expect(ok.errorCount).toBe(12000);
    expect(ok.errorsTruncated).toBe(true);
    expect(problemDetailsSchema.safeParse(base).success).toBe(true);
    expect(problemDetailsSchema.safeParse({ ...base, errorCount: '5' }).success).toBe(false);
    expect(problemDetailsSchema.safeParse({ ...base, errorsTruncated: 1 }).success).toBe(false);
  });
  it('未知の code は拒否し、未知のキーは通す（互換のための許容）', () => {
    const base = { type: 't', title: 't', status: 400, requestId: 'r' };
    expect(problemDetailsSchema.safeParse({ ...base, code: 'NOPE' }).success).toBe(false);
    expect(problemDetailsSchema.safeParse({ ...base, code: 'NOT_FOUND', extra: 1 }).success).toBe(
      true,
    );
  });
});

describe('zodIssuesToFieldErrors', () => {
  it('入れ子のパスを items[0].version の形にする', () => {
    expect(formatPath(['items', 0, 'version'])).toBe('items[0].version');
  });
  it('型違い・必須・範囲・未知キーを設計のコードに対応させる', () => {
    const schema = z.strictObject({
      a: z.string(),
      b: z.number().max(10),
      c: z.string().min(3),
      d: z.string().max(2),
    });
    const r = schema.safeParse({ b: 11, c: 'x', d: 'xyz', zzz: 1 });
    expect(r.success).toBe(false);
    if (!r.success) {
      const byField = Object.fromEntries(
        zodIssuesToFieldErrors(r.error).map((e) => [e.field, e.code]),
      );
      expect(byField).toEqual({
        a: 'REQUIRED',
        b: 'OUT_OF_RANGE',
        c: 'TOO_SHORT',
        d: 'TOO_LONG',
        zzz: 'UNKNOWN_FIELD',
      });
    }
  });
});

describe('CSV の行エラーコード', () => {
  it('TEXT_INVALID_CHAR が定義されている', async () => {
    const { CSV_ROW_ERROR_CODES } = await import('./csv.js');
    expect(CSV_ROW_ERROR_CODES).toContain('TEXT_INVALID_CHAR');
  });
});
