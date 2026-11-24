import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { zodIssuesToFieldErrors } from './validation.js';

// [TC-C05] zod の issue から API の項目エラーコードへの推定（API 2.5）：種類ごとの全分岐
const codes = (schema: z.ZodType, value: unknown, reportInput = false) => {
  const r = schema.safeParse(value, { reportInput });
  if (r.success) throw new Error('検査を通ってしまった');
  return zodIssuesToFieldErrors(r.error).map((e) => e.code);
};

describe('zodIssuesToFieldErrors：コードの推定', () => {
  it('[TC-C05c] 型違い：入力値が issue に入っていれば INVALID_TYPE、未指定（undefined）は REQUIRED。入力値を含めない既定の解析では、型違いも REQUIRED になる（zod 4 の既定。製品のスキーマは入力値を見る独自のエラー関数で INVALID_TYPE を返す。auth.test.ts・projects.test.ts）', () => {
    const schema = z.object({ a: z.string() });
    expect(codes(schema, {}, true)).toEqual(['REQUIRED']);
    expect(codes(schema, { a: 1 }, true)).toEqual(['INVALID_TYPE']);
    expect(codes(schema, { a: 1 })).toEqual(['REQUIRED']); // 既定では入力値が無いので区別できない（現状の挙動の記録）
  });

  it('[TC-C05d] 大きすぎ：文字列・配列は TOO_LONG、数値は OUT_OF_RANGE（境界：上限ちょうどは通る）', () => {
    expect(codes(z.string().max(3), 'abcd')).toEqual(['TOO_LONG']);
    expect(codes(z.array(z.number()).max(1), [1, 2])).toEqual(['TOO_LONG']);
    expect(codes(z.number().max(10), 11)).toEqual(['OUT_OF_RANGE']);
    expect(z.number().max(10).safeParse(10).success).toBe(true);
  });

  it('[TC-C05e] 小さすぎ：文字列・配列は TOO_SHORT、数値は OUT_OF_RANGE（下限ちょうどは通る）', () => {
    expect(codes(z.string().min(2), 'a')).toEqual(['TOO_SHORT']);
    expect(codes(z.array(z.number()).min(2), [1])).toEqual(['TOO_SHORT']);
    expect(codes(z.number().min(0), -1)).toEqual(['OUT_OF_RANGE']);
    expect(z.number().min(0).safeParse(0).success).toBe(true);
  });

  it('[TC-C05f] そのほか（形式・列挙）は INVALID_FORMAT。メッセージが機械用コードならそのまま使う', () => {
    expect(codes(z.string().regex(/^a$/), 'b')).toEqual(['INVALID_FORMAT']);
    expect(codes(z.enum(['x', 'y']), 'z')).toEqual(['INVALID_FORMAT']);
    expect(
      codes(
        z.string().refine(() => false, { message: 'DUPLICATE' }),
        'a',
      ),
    ).toEqual(['DUPLICATE']);
  });
});
