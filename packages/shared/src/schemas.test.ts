import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  FORBIDDEN_CHARS_MULTILINE,
  FORBIDDEN_CHARS_SINGLE_LINE,
  dateOnlySchema,
  dateTimeMinuteSchema,
  displayNameSchema,
  hasControlChars,
  hoursSchema,
  isOrdered,
  loginIdSchema,
  optionalText,
  pageQuerySchema,
  passwordShapeIssues,
  progressSchema,
  requiredText,
  uuidSchema,
  versionSchema,
} from './schemas.js';
import { zodIssuesToFieldErrors } from './validation.js';

/** 検査に失敗したときの最初の機械判定コード。成功なら undefined。 */
function firstCode(schema: z.ZodType, input: unknown): string | undefined {
  const r = schema.safeParse(input);
  return r.success ? undefined : zodIssuesToFieldErrors(r.error)[0]?.code;
}

describe('requiredText（タスク名：1〜100文字）', () => {
  const name = requiredText({ max: 100 });
  it('境界：1文字と100文字は通り、101文字は TOO_LONG', () => {
    expect(name.parse('あ')).toBe('あ');
    expect(name.parse('a'.repeat(100))).toHaveLength(100);
    expect(firstCode(name, 'a'.repeat(101))).toBe('TOO_LONG');
  });
  it('文字数はコードポイントで数える（サロゲートペアは1文字）', () => {
    expect(name.parse('𠮷'.repeat(100))).toBeTruthy();
    expect(firstCode(name, '𠮷'.repeat(101))).toBe('TOO_LONG');
  });
  it('前後の空白（全角を含む）を除き、空になれば REQUIRED', () => {
    expect(name.parse('　 名前 　')).toBe('名前');
    expect(firstCode(name, '  　 ')).toBe('REQUIRED');
  });
  it('未指定は REQUIRED、型違いは INVALID_TYPE', () => {
    expect(firstCode(name, undefined)).toBe('REQUIRED');
    expect(firstCode(name, 123)).toBe('INVALID_TYPE');
  });
  it('制御文字は INVALID_FORMAT。改行は 1 行の項目では不可、multiline のときだけ許し CRLF は LF にそろえる', () => {
    expect(firstCode(name, 'a\u0007b')).toBe('INVALID_FORMAT');
    expect(firstCode(name, 'a\u0000b')).toBe('INVALID_FORMAT');
    expect(firstCode(name, 'a\nb')).toBe('INVALID_FORMAT');
    expect(firstCode(name, 'a\r\nb')).toBe('INVALID_FORMAT');
    expect(requiredText({ max: 10, multiline: true }).parse('a\r\nb')).toBe('a\nb');
    expect(firstCode(optionalText({ max: 10 }), 'a\nb')).toBe('INVALID_FORMAT');
    expect(optionalText({ max: 10, multiline: true }).parse('a\r\nb')).toBe('a\nb');
    expect(firstCode(displayNameSchema, 'a\nb')).toBe('INVALID_FORMAT');
  });
});

describe('optionalText（メモ：2000文字）', () => {
  const memo = optionalText({ max: 2000 });
  it('null は未入力として通り、空文字は INVALID_FORMAT', () => {
    expect(memo.parse(null)).toBeNull();
    expect(firstCode(memo, '')).toBe('INVALID_FORMAT');
  });
  it('境界：2000文字は通り、2001文字は TOO_LONG', () => {
    expect(memo.parse('a'.repeat(2000))).toHaveLength(2000);
    expect(firstCode(memo, 'a'.repeat(2001))).toBe('TOO_LONG');
  });
});

describe('hoursSchema（工数）', () => {
  it.each([
    ['0', '0.00'],
    ['0.00', '0.00'],
    ['1.33', '1.33'],
    ['8', '8.00'],
    ['1.5', '1.50'],
    ['999.99', '999.99'],
  ])('%s は保存できる（%s にそろう）', (input, expected) => {
    expect(hoursSchema.parse(input)).toBe(expected);
  });
  it.each([
    ['-1', 'OUT_OF_RANGE'],
    ['1000', 'OUT_OF_RANGE'],
    ['0.333', 'DECIMAL_SCALE'],
    ['1.333', 'DECIMAL_SCALE'],
    ['abc', 'INVALID_FORMAT'],
    ['', 'INVALID_FORMAT'],
    ['1e2', 'INVALID_FORMAT'],
    ['0001', 'INVALID_FORMAT'],
    ['１２', 'INVALID_FORMAT'],
  ])('%s は拒否（%s）', (input, code) => {
    expect(firstCode(hoursSchema, input)).toBe(code);
  });
  it('JSON の数値は受け付けない', () => {
    expect(firstCode(hoursSchema, 8)).toBe('INVALID_TYPE');
  });
});

describe('progressSchema', () => {
  it('境界：0 と 100 は通り、-1 と 101 は OUT_OF_RANGE', () => {
    expect(progressSchema.parse(0)).toBe(0);
    expect(progressSchema.parse(100)).toBe(100);
    expect(firstCode(progressSchema, -1)).toBe('OUT_OF_RANGE');
    expect(firstCode(progressSchema, 101)).toBe('OUT_OF_RANGE');
  });
  it('小数・文字列は INVALID_TYPE', () => {
    expect(firstCode(progressSchema, 50.5)).toBe('INVALID_TYPE');
    expect(firstCode(progressSchema, '50')).toBe('INVALID_TYPE');
  });
});

describe('dateOnlySchema', () => {
  it('範囲の端は通る', () => {
    expect(dateOnlySchema.parse('2000-01-01')).toBe('2000-01-01');
    expect(dateOnlySchema.parse('2099-12-31')).toBe('2099-12-31');
    expect(dateOnlySchema.parse('2024-02-29')).toBe('2024-02-29');
  });
  it.each([
    ['1999-12-31', 'OUT_OF_RANGE'],
    ['2100-01-01', 'OUT_OF_RANGE'],
    ['2023-02-29', 'INVALID_FORMAT'],
    ['2026-13-01', 'INVALID_FORMAT'],
    ['2026/09/15', 'INVALID_FORMAT'],
    ['12345', 'INVALID_FORMAT'],
  ])('%s は拒否（%s）', (input, code) => {
    expect(firstCode(dateOnlySchema, input)).toBe(code);
  });
});

describe('dateTimeMinuteSchema（実績日時）', () => {
  it('オフセット付き・Z の分単位を UTC の Date にする', () => {
    expect(dateTimeMinuteSchema.parse('2026-09-15T09:00+09:00').toISOString()).toBe(
      '2026-09-15T00:00:00.000Z',
    );
    expect(dateTimeMinuteSchema.parse('2026-09-15T09:00:00Z').toISOString()).toBe(
      '2026-09-15T09:00:00.000Z',
    );
  });
  it.each(['2026-09-15T09:00:30+09:00', '2026-09-15T09:00:00.500Z'])(
    '分未満（%s）は拒否',
    (input) => {
      expect(firstCode(dateTimeMinuteSchema, input)).toBe('INVALID_FORMAT');
    },
  );
  it.each(['2026-09-15T09:00', '2026-09-15', 'abc', '2026-13-15T09:00Z'])(
    'オフセットなし・不正な形式（%s）は拒否',
    (input) => {
      expect(firstCode(dateTimeMinuteSchema, input)).toBe('INVALID_FORMAT');
    },
  );
});

describe('isOrdered', () => {
  it('どちらかが無ければ検査しない。同じ値は許し、逆転は不可', () => {
    expect(isOrdered('2026-01-01', null)).toBe(true);
    expect(isOrdered(undefined, '2026-01-01')).toBe(true);
    expect(isOrdered('2026-01-01', '2026-01-01')).toBe(true);
    expect(isOrdered('2026-01-02', '2026-01-01')).toBe(false);
    expect(isOrdered(new Date('2026-01-01T00:00Z'), new Date('2025-12-31T00:00Z'))).toBe(false);
  });
});

describe('loginIdSchema', () => {
  it('小文字に正規化して通す', () => {
    expect(loginIdSchema.parse(' Taro.Yamada ')).toBe('taro.yamada');
  });
  it.each(['ab', '-abc', 'a'.repeat(65), 'taro yamada', '山田太郎'])('%s は拒否', (input) => {
    expect(firstCode(loginIdSchema, input)).toBe('INVALID_FORMAT');
  });
  it('境界：3文字と64文字は通る', () => {
    expect(loginIdSchema.parse('abc')).toBe('abc');
    expect(loginIdSchema.parse('a'.repeat(64))).toHaveLength(64);
  });
});

describe('hasControlChars（BUG-011）', () => {
  it('C0（NUL・タブ・CR・LF を含む）・DEL・C1 を含めば true', () => {
    for (const c of [
      '\u0000',
      '\u0001',
      '\t',
      '\r',
      '\n',
      '\u001F',
      '\u007F',
      '\u0080',
      '\u009F',
    ]) {
      expect(hasControlChars(`a${c}b`), JSON.stringify(c)).toBe(true);
    }
  });

  it('制御文字でなければ false（空白・全角・記号・書式文字は対象外）', () => {
    for (const v of ['', 'taro', 'a b', 'Ｔａｒｏ　', 'a!@#', ' ', '​']) {
      expect(hasControlChars(v), JSON.stringify(v)).toBe(false);
    }
  });
});

describe('displayNameSchema', () => {
  it('NFKC に正規化する（半角カナ・全角英数・全角空白）', () => {
    expect(displayNameSchema.parse('ﾔﾏﾀﾞ　Ａ')).toBe('ヤマダ A');
  });
  it('匿名化済みの接頭辞は拒否し、51文字は TOO_LONG', () => {
    expect(firstCode(displayNameSchema, '匿名化済み-0001')).toBe('INVALID_FORMAT');
    expect(firstCode(displayNameSchema, 'あ'.repeat(51))).toBe('TOO_LONG');
    expect(displayNameSchema.parse('あ'.repeat(50))).toHaveLength(50);
  });
});

describe('uuidSchema・versionSchema', () => {
  it('UUID の形式を検査する', () => {
    expect(uuidSchema.parse('0b7e9a4e-2f2c-4b6f-9d0a-6f0f1f1b7a11')).toBeTruthy();
    expect(firstCode(uuidSchema, 'not-a-uuid')).toBe('INVALID_FORMAT');
  });
  it('版番号は 1 以上の整数', () => {
    expect(versionSchema.parse(1)).toBe(1);
    expect(firstCode(versionSchema, 0)).toBe('OUT_OF_RANGE');
    expect(firstCode(versionSchema, 1.5)).toBe('INVALID_TYPE');
  });
});

describe('passwordShapeIssues', () => {
  it('12文字・英字と数字ありは通る', () => {
    expect(passwordShapeIssues('abcdefgh1234')).toEqual([]);
  });
  it('11文字は短すぎ、129文字は長すぎる（境界）', () => {
    expect(passwordShapeIssues('abcdefghij1')).toContain('PASSWORD_TOO_SHORT');
    expect(passwordShapeIssues('a1' + 'x'.repeat(127))).toContain('PASSWORD_TOO_LONG');
    expect(passwordShapeIssues('a1' + 'x'.repeat(126))).toEqual([]);
  });
  it('英字だけ・数字だけは拒否', () => {
    expect(passwordShapeIssues('abcdefghijkl')).toContain('PASSWORD_NEEDS_LETTER_AND_DIGIT');
    expect(passwordShapeIssues('123456789012')).toContain('PASSWORD_NEEDS_LETTER_AND_DIGIT');
  });
  it('ログイン ID と同じは大文字小文字を区別せず拒否', () => {
    expect(passwordShapeIssues('Taro-Yamada1', 'taro-yamada1')).toContain(
      'PASSWORD_SAME_AS_LOGIN_ID',
    );
  });
});

describe('pageQuerySchema', () => {
  const q = pageQuerySchema({ defaultLimit: 100, maxLimit: 1000 });
  it('既定値と境界', () => {
    expect(q.parse({})).toEqual({ limit: 100, offset: 0 });
    expect(q.parse({ limit: '1000', offset: '0' })).toEqual({ limit: 1000, offset: 0 });
    expect(firstCode(q, { limit: '1001' })).toBe('OUT_OF_RANGE');
    expect(firstCode(q, { limit: '0' })).toBe('OUT_OF_RANGE');
    expect(firstCode(q, { offset: '-1' })).toBe('INVALID_FORMAT');
  });
  it('未知のキーは UNKNOWN_FIELD', () => {
    expect(firstCode(q, { foo: '1' })).toBe('UNKNOWN_FIELD');
  });
});

describe('レビュー指摘の境界値（RV0-004・008・009）', () => {
  it.each([
    '2026-02-30T10:00+09:00',
    '2026-02-01T24:00Z',
    '2026-02-01T23:60Z',
    '2026-13-01T10:00Z',
    '2026-02-01T10:00+25:00',
    '2026-02-01T10:00+14:01',
    '2026-02-01T10:00+09:60',
    '2023-02-29T10:00Z',
  ])('暦にない日時・不正なオフセット（%s）は INVALID_FORMAT', (input) => {
    expect(firstCode(dateTimeMinuteSchema, input)).toBe('INVALID_FORMAT');
  });
  it.each(['1800-01-01T00:00Z', '2100-01-01T00:00Z', '1999-12-31T14:59Z'])(
    '年の範囲外（%s）は OUT_OF_RANGE',
    (input) => {
      expect(firstCode(dateTimeMinuteSchema, input)).toBe('OUT_OF_RANGE');
    },
  );
  it('境界：23:59・うるう日・オフセット ±14:00 は通る', () => {
    expect(dateTimeMinuteSchema.parse('2024-02-29T23:59Z').toISOString()).toBe(
      '2024-02-29T23:59:00.000Z',
    );
    expect(dateTimeMinuteSchema.parse('2026-02-01T10:00+14:00').toISOString()).toBe(
      '2026-01-31T20:00:00.000Z',
    );
    expect(dateTimeMinuteSchema.parse('2026-02-01T10:00-14:00').toISOString()).toBe(
      '2026-02-02T00:00:00.000Z',
    );
  });

  it('工数の整数部の先頭の 0 は正規形にする', () => {
    expect(hoursSchema.parse('007')).toBe('7.00');
    expect(hoursSchema.parse('00')).toBe('0.00');
    expect(hoursSchema.parse('0.5')).toBe('0.50');
    expect(hoursSchema.parse('010.5')).toBe('10.50');
  });

  it('パスワードの「英字」は ASCII（かな・漢字だけでは満たさない）。全角英数は NFKC で満たす', () => {
    expect(passwordShapeIssues('あいうえおかきくけこさ1')).toContain(
      'PASSWORD_NEEDS_LETTER_AND_DIGIT',
    );
    expect(passwordShapeIssues('abcdefghijkl１２')).toEqual([]);
    expect(passwordShapeIssues('ａｂｃｄｅｆｇｈｉｊｋ１')).toEqual([]);
  });
});

describe('不可視・双方向制御の文字（SEC-069）', () => {
  const BIDI = [
    '\u202A',
    '\u202B',
    '\u202C',
    '\u202D',
    '\u202E',
    '\u2066',
    '\u2067',
    '\u2068',
    '\u2069',
  ];
  const MARKS = ['\u200E', '\u200F', '\u061C'];
  const ZERO_WIDTH = ['\u200B', '\u200C', '\u200D', '\u2060', '\uFEFF'];
  /** SEC-085：見えない結合文字・点字の空白（1行の項目だけ拒否）。 */
  const INVISIBLE = ['͏', '឴', '឵', '⠀'];
  const SEPARATORS = ['\u2028', '\u2029'];
  const singleLine = [requiredText({ max: 20 }), optionalText({ max: 20 }), displayNameSchema];

  it.each(
    [...BIDI, ...MARKS, ...ZERO_WIDTH, ...SEPARATORS, ...INVISIBLE].map((c) => [
      c.codePointAt(0)?.toString(16),
      c,
    ]),
  )('1行の項目は U+%s を INVALID_FORMAT にする（名前・任意の文・表示名）', (_code, ch) => {
    for (const schema of singleLine) {
      expect(firstCode(schema, `a${ch}b`)).toBe('INVALID_FORMAT');
    }
  });

  it('複数行の項目は埋め込み・分離・行区切りだけ拒否し、方向のマークとゼロ幅は通す', () => {
    const multi = [
      requiredText({ max: 20, multiline: true }),
      optionalText({ max: 20, multiline: true }),
    ];
    for (const ch of [...BIDI, ...SEPARATORS]) {
      for (const schema of multi) expect(firstCode(schema, `a${ch}b`)).toBe('INVALID_FORMAT');
    }
    for (const ch of [...MARKS, ...ZERO_WIDTH.slice(0, 4)]) {
      for (const schema of multi) expect(firstCode(schema, `a${ch}b`)).toBeUndefined();
    }
  });

  // SEC-078：書式文字（Cf）すべてと、空白に見えるハングルの埋め字は、1行の項目で拒否する。
  // 不可視の文字をソースに直接書かないよう、コードポイントから作る。
  const cp = (...codes: number[]): string[] => codes.map((c) => String.fromCodePoint(c));
  const OTHER_FORMAT = cp(0x00ad, 0x180e, 0x206a, 0x206f, 0xfff9, 0xfffb, 0xe0001, 0xe0041);
  const HANGUL_FILLERS = cp(0x115f, 0x1160, 0x3164, 0xffa0);
  const TAGS = cp(0xe0000, 0xe0001, 0xe0041, 0xe007f);

  it.each([...OTHER_FORMAT, ...HANGUL_FILLERS].map((c) => [c.codePointAt(0)?.toString(16), c]))(
    '1行の項目は U+%s（その他の書式文字・ハングルの埋め字）を INVALID_FORMAT にする（SEC-078）',
    (_code, ch) => {
      for (const schema of singleLine) {
        expect(firstCode(schema, `a${ch}b`)).toBe('INVALID_FORMAT');
      }
    },
  );

  it('ZWJ を含む組み合わせの絵文字（家族）の名前は、1行の項目では保存できない（設計 v0.10 の副作用）', () => {
    const zwj = String.fromCodePoint(0x200d);
    const family = ['👨', '👩', '👧'].join(zwj);
    expect(firstCode(requiredText({ max: 20 }), family)).toBe('INVALID_FORMAT');
  });

  it('複数行の項目はタグ文字（U+E0000〜E007F）を拒否し、範囲の外（U+E0080・U+DFFFF）は通す（SEC-078）', () => {
    const multi = [
      requiredText({ max: 20, multiline: true }),
      optionalText({ max: 20, multiline: true }),
    ];
    for (const ch of TAGS) {
      for (const schema of multi) expect(firstCode(schema, `a${ch}b`)).toBe('INVALID_FORMAT');
      expect(FORBIDDEN_CHARS_MULTILINE.test(ch)).toBe(true);
    }
    for (const ch of cp(0xe0080, 0xdffff)) {
      for (const schema of multi) expect(firstCode(schema, `a${ch}b`)).toBeUndefined();
    }
  });

  it('通常の日本語・絵文字・結合文字・ZWJ なしの文字は通る', () => {
    expect(requiredText({ max: 20 }).parse('設計 ①〜③ 👍')).toBe('設計 ①〜③ 👍');
  });

  it('異体字セレクタ（IVS・絵文字）は拒否しない（SEC-085）', () => {
    for (const text of ['葛󠄀城', '辻︀', '❤️', '#️⃣']) {
      expect(requiredText({ max: 20 }).parse(text)).toBe(text);
      expect(FORBIDDEN_CHARS_SINGLE_LINE.test(text)).toBe(false);
    }
  });

  it('共有の文字集合を CSV の取り込みでも使える（1行の集合は複数行の集合を含む）', () => {
    for (const ch of [...BIDI, ...SEPARATORS]) {
      expect(FORBIDDEN_CHARS_MULTILINE.test(ch)).toBe(true);
      expect(FORBIDDEN_CHARS_SINGLE_LINE.test(ch)).toBe(true);
    }
    for (const ch of [...MARKS, ...ZERO_WIDTH, ...INVISIBLE]) {
      expect(FORBIDDEN_CHARS_MULTILINE.test(ch)).toBe(false);
      expect(FORBIDDEN_CHARS_SINGLE_LINE.test(ch)).toBe(true);
    }
  });
});
