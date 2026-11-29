/**
 * 入力の共通スキーマ（DES-050 (1)(9)、REQ-014）。画面とサーバーで同じものを使う。
 * 違反の種類は issue のメッセージに機械判定用のコードを入れて表す（validation.ts が拾う）。
 */
import { z } from 'zod';
import {
  ANONYMIZED_NAME_PREFIX,
  LOGIN_ID_PATTERN,
  MAX_LENGTH,
  PROGRESS_MAX,
  PROGRESS_MIN,
  USER_ROLES,
} from './constants.js';
import { isInDateRange, isRealDate } from './date.js';
import type { FieldErrorCode } from './errors.js';

const typeError = (iss: { input?: unknown }): FieldErrorCode =>
  iss.input === undefined ? 'REQUIRED' : 'INVALID_TYPE';

/** LF を除く制御文字（C0・DEL・C1）。 */
// eslint-disable-next-line no-control-regex -- 制御文字の検出が目的のため
const CONTROL_CHARS = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;

/**
 * 見た目を偽れる不可視・双方向制御の文字（SEC-069・SEC-078）。CSV の取り込み（TEXT_INVALID_CHAR）も同じ集合を使う。
 *  - U+202A〜202E（双方向の埋め込み・上書き）と U+2066〜2069（分離）：文字の並びの見た目だけを入れ替えられる
 *  - U+2028・U+2029：行・段落の区切り（LF にそろわず、1行の項目や表示を崩す）
 *  - U+E0000〜E007F（タグ文字。見えない英字として文を隠せる。SEC-078）
 * 複数行の項目（お知らせの本文・説明・タスクのメモ）は、この集合だけを拒否する。
 * 正規表現は u フラグつき・g フラグなし（test の lastIndex の持ち越しを避ける）。
 */
export const FORBIDDEN_CHARS_MULTILINE =
  /[\u202A-\u202E\u2066-\u2069\u2028\u2029\u{E0000}-\u{E007F}]/u;
/**
 * 1行の項目で拒否する集合（SEC-069・SEC-078）：上の集合に加え、
 *  - Unicode の書式文字（\p{Cf}）すべて（方向のマーク U+200E・200F・061C、ゼロ幅の U+200B〜200D・2060・FEFF、
 *    ソフトハイフン U+00AD、U+180E、U+206A〜206F、U+FFF9〜FFFB など。同じに見える別名を作れる）。
 *    ZWJ・ZWNJ（U+200D・200C）も拒否する：除く理由がない（設計 v0.10 の副作用として、組み合わせの絵文字・
 *    ペルシア語などの ZWNJ を含む名前は保存できないことを PMO が受け入れ済み）。
 *  - ハングルの埋め字 U+115F・U+1160・U+3164・U+FFA0（空白に見えるが書式文字ではない）
 *  - 見えない結合文字 U+034F（CGJ）・U+17B4・U+17B5（クメール）と、点字の空白 U+2800（SEC-085）
 *  異体字セレクタ（U+FE00〜FE0F・U+E0100〜E01EF）は拒否しない：人名の異体字（IVS）・絵文字で正しく使われる。
 * 前後の FEFF は trim で先に除かれる。
 */
export const FORBIDDEN_CHARS_SINGLE_LINE =
  // \u7D50\u5408\u6587\u5B57\uFF08U+034F\u30FB17B4\u30FB17B5\uFF09\u306F\u6587\u5B57\u30AF\u30E9\u30B9\u306B\u5165\u308C\u308B\u3068 lint\uFF08no-misleading-character-class\uFF09\u304C\u8AA4\u8AAD\u3092\u7591\u3046\u306E\u3067\u3001
  // \u9078\u629E\u80A2\u3068\u3057\u3066\u5225\u306B\u66F8\u304F\u3002
  /[\p{Cf}\u2028\u2029\u115F\u1160\u2800\u3164\uFFA0\u{E0000}-\u{E007F}]|\u034F|\u17B4|\u17B5/u;

/** 制御文字・不可視文字を含むか（複数行かどうかで集合が変わる）。CSV の取り込み（TEXT_INVALID_CHAR）も同じ関数を使う。 */
export function hasForbiddenChars(s: string, multiline: boolean): boolean {
  return (
    CONTROL_CHARS.test(s) ||
    (multiline ? FORBIDDEN_CHARS_MULTILINE : FORBIDDEN_CHARS_SINGLE_LINE).test(s)
  );
}

/**
 * LF を含むすべての制御文字（C0・DEL・C1）を、位置を問わず含むか（BUG-011）。前後の空白の除去は、呼び出し側で先に行う。
 * 形式を細かく検査しない入力（ログイン ID）にも使う。
 * PostgreSQL の text は NUL（U+0000）を保存・比較できず（22021）、DB に渡すと 500 になるため、入力の検査で断る。
 * 登録できるログイン ID（LOGIN_ID_PATTERN）は制御文字を含まないので、断っても ID の有無は分からない。
 */
export function hasControlChars(s: string): boolean {
  return CONTROL_CHARS.test(s) || s.includes('\n');
}

/** 文字数は Unicode のコードポイントで数える（DB の char_length と一致）。 */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

/** 前後の空白（全角を含む）を除き、改行を LF にそろえる。 */
export function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

export interface TextOptions {
  /** 最大文字数（コードポイント）。 */
  max: number;
  /** 空文字（trim 後）を許すか。許さない場合は REQUIRED。既定は許さない。 */
  allowEmpty?: boolean;
  /** 改行（LF）を許すか。既定は許さない（1行の項目）。メモ・説明・お知らせの本文だけ true（DES-036）。 */
  multiline?: boolean;
}

/** 必須の文字列。trim・LF 統一のうえ、空・制御文字・長さを検査する。 */
export function requiredText({ max, allowEmpty = false, multiline = false }: TextOptions) {
  return z
    .string({ error: typeError })
    .transform(normalizeText)
    .pipe(
      z.string().superRefine((s, ctx) => {
        if (s === '' && !allowEmpty) {
          ctx.addIssue({ code: 'custom', message: 'REQUIRED', input: s });
        } else if (hasForbiddenChars(s, multiline) || (!multiline && s.includes('\n'))) {
          ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
        } else if (codePointLength(s) > max) {
          ctx.addIssue({ code: 'custom', message: 'TOO_LONG', input: s });
        }
      }),
    );
}

/** 任意の文字列。未入力は null。空文字は未入力として扱わず INVALID_FORMAT にする（API 2.1）。 */
export function optionalText({ max, multiline = false }: { max: number; multiline?: boolean }) {
  return z
    .string({ error: typeError })
    .transform(normalizeText)
    .pipe(
      z.string().superRefine((s, ctx) => {
        if (s === '' || hasForbiddenChars(s, multiline) || (!multiline && s.includes('\n'))) {
          ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
        } else if (codePointLength(s) > max) {
          ctx.addIssue({ code: 'custom', message: 'TOO_LONG', input: s });
        }
      }),
    )
    .nullable();
}

export const uuidSchema = z.string({ error: typeError }).superRefine((s, ctx) => {
  if (!z.uuid().safeParse(s).success) {
    ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
  }
});

/** 版番号（楽観ロック。ADR-005）。 */
export const versionSchema = z
  .number({ error: typeError })
  .int({ error: 'INVALID_TYPE' })
  .min(1, { error: 'OUT_OF_RANGE' });

/** `yyyy-mm-dd`、2000-01-01〜2099-12-31 の実在する日付。 */
export const dateOnlySchema = z.string({ error: typeError }).superRefine((s, ctx) => {
  if (!isRealDate(s)) {
    ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
  } else if (!isInDateRange(s)) {
    ctx.addIssue({ code: 'custom', message: 'OUT_OF_RANGE', input: s });
  }
});

/**
 * 工数。10進文字列のみ（JSON の数値は受け付けない）。0〜999.99、小数第3位以下は拒否（丸めない）。
 * 出力は小数2桁にそろえた文字列（"8" → "8.00"）。
 */
const HOURS_PATTERN = /^(-)?(\d+)(?:\.(\d+))?$/;
export const hoursSchema = z
  .string({ error: typeError })
  .superRefine((s, ctx) => {
    const m = HOURS_PATTERN.exec(s);
    const fail = (message: FieldErrorCode) => ctx.addIssue({ code: 'custom', message, input: s });
    if (!m) return fail('INVALID_FORMAT');
    if (m[1]) return fail('OUT_OF_RANGE');
    if ((m[3] ?? '').length > 2) return fail('DECIMAL_SCALE');
    const int = m[2] ?? '';
    if (int.length > 3) return fail(Number(int) > 999 ? 'OUT_OF_RANGE' : 'INVALID_FORMAT');
  })
  .transform((s) => {
    const [int = '0', frac = ''] = s.split('.');
    // 整数部の先頭の 0 を除き、正規形（"007" → "7.00"）にする。比較・履歴で別の値にならないように。
    return `${String(Number(int))}.${frac.padEnd(2, '0')}`;
  });

export const progressSchema = z
  .number({ error: typeError })
  .int({ error: 'INVALID_TYPE' })
  .min(PROGRESS_MIN, { error: 'OUT_OF_RANGE' })
  .max(PROGRESS_MAX, { error: 'OUT_OF_RANGE' });

/**
 * 実績日時。ISO 8601（オフセット付き、`Z` 可）。分未満は拒否（秒・小数秒が0以外）。
 * 暦にない日時（2/30・24:00・23:60）・オフセットが ±14:00 を超えるものは INVALID_FORMAT、
 * 日付部が 2000〜2099 年の外なら OUT_OF_RANGE（日付と同じ範囲。設計判断 J-1）。
 * JavaScript の Date.parse は日のあふれを繰り上げるため、各部を数値で検査してから作る。
 * 検査後は Date（UTC の一点）にする。
 */
const ACTUAL_AT_MIN = new Date('2000-01-01T00:00:00+09:00');
const ACTUAL_AT_MAX = new Date('2099-12-31T23:59:00+09:00');
const DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:\d{2})$/;
/**
 * ISO 8601 の日時（オフセット付き、`Z` 可）を検査して Date にする共通部分。
 * requireMinute が true なら分未満を拒否する（実績日時）。false なら秒・ミリ秒（3桁まで）を保つ（お知らせの表示期間など）。
 */
function isoDateTimeSchema(requireMinute: boolean) {
  return z.string({ error: typeError }).transform((s, ctx) => {
    const fail = (message: FieldErrorCode) => {
      ctx.addIssue({ code: 'custom', message, input: s });
      return z.NEVER;
    };
    const m = DATETIME_PATTERN.exec(s);
    if (!m) return fail('INVALID_FORMAT');
    const [, y = '', mo = '', d = '', h = '', mi = '', sec = '0', frac = '0', tz = ''] = m;
    const date = `${y}-${mo}-${d}`;
    if (!isRealDate(date) || Number(h) > 23 || Number(mi) > 59 || Number(sec) > 59) {
      return fail('INVALID_FORMAT');
    }
    if (requireMinute && (Number(sec) !== 0 || Number(`0.${frac}`) !== 0)) {
      return fail('INVALID_FORMAT');
    }
    let offsetMin = 0;
    if (tz !== 'Z') {
      const oh = Number(tz.slice(1, 3));
      const om = Number(tz.slice(4, 6));
      if (om > 59 || oh * 60 + om > 14 * 60) return fail('INVALID_FORMAT');
      offsetMin = (tz.startsWith('-') ? -1 : 1) * (oh * 60 + om);
    }
    // setUTCFullYear を使う（Date.UTC は 0〜99 年を 1900 年代として扱うため）。
    const wall = new Date(0);
    wall.setUTCFullYear(Number(y), Number(mo) - 1, Number(d));
    const ms = requireMinute ? 0 : Math.floor(Number(`0.${frac}`) * 1000);
    wall.setUTCHours(Number(h), Number(mi), requireMinute ? 0 : Number(sec), ms);
    const instant = new Date(wall.getTime() - offsetMin * 60_000);
    // 範囲は日本時間の 2000-01-01 00:00〜2099-12-31 23:59（設計 v0.5。DB の CHECK と同じ）。
    if (instant < ACTUAL_AT_MIN || instant > ACTUAL_AT_MAX) return fail('OUT_OF_RANGE');
    return instant;
  });
}

export const dateTimeMinuteSchema = isoDateTimeSchema(true);

/** 秒まで受け付ける日時（お知らせの表示期間・停止予定。API 4.7）。範囲・形式の検査は実績日時と同じ。 */
export const dateTimeSchema = isoDateTimeSchema(false);

/** 開始 ≤ 終了か。どちらかが無ければ検査しない（DATE_ORDER・DATETIME_ORDER の判定用）。 */
export function isOrdered<T extends string | Date>(
  start: T | null | undefined,
  end: T | null | undefined,
): boolean {
  if (start == null || end == null) return true;
  return start <= end;
}

export const loginIdSchema = z
  .string({ error: typeError })
  .transform((s) => s.trim().toLowerCase())
  .pipe(
    z.string().superRefine((s, ctx) => {
      if (s === '') ctx.addIssue({ code: 'custom', message: 'REQUIRED', input: s });
      else if (!LOGIN_ID_PATTERN.test(s)) {
        ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
      }
    }),
  );

/** 表示名。NFKC 正規化のうえ 1〜50 文字。匿名化済みの接頭辞は使えない（DES-050 (9)）。 */
export const displayNameSchema = z
  .string({ error: typeError })
  .transform((s) => normalizeText(s.normalize('NFKC')))
  .pipe(
    z.string().superRefine((s, ctx) => {
      if (s === '') ctx.addIssue({ code: 'custom', message: 'REQUIRED', input: s });
      else if (
        hasForbiddenChars(s, false) ||
        s.includes('\n') ||
        s.startsWith(ANONYMIZED_NAME_PREFIX)
      ) {
        ctx.addIssue({ code: 'custom', message: 'INVALID_FORMAT', input: s });
      } else if (codePointLength(s) > MAX_LENGTH.displayName) {
        ctx.addIssue({ code: 'custom', message: 'TOO_LONG', input: s });
      }
    }),
  );

export const userRoleSchema = z.enum(USER_ROLES, { error: 'INVALID_FORMAT' });

/**
 * パスワードの形の検査（DES-050 (8) のうち、一覧・外部照会を要さない部分）。
 * 返り値は違反のコード。よく使われる一覧・漏えい照会は認証の増分で追加する。
 */
export function passwordShapeIssues(password: string, loginId?: string): FieldErrorCode[] {
  const p = password.normalize('NFKC');
  const issues: FieldErrorCode[] = [];
  const len = codePointLength(p);
  if (len < 12) issues.push('PASSWORD_TOO_SHORT');
  if (len > 128) issues.push('PASSWORD_TOO_LONG');
  if (!/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) issues.push('PASSWORD_NEEDS_LETTER_AND_DIGIT'); // 英字は ASCII（RV0-009）
  if (loginId !== undefined && p.toLowerCase() === loginId.toLowerCase()) {
    issues.push('PASSWORD_SAME_AS_LOGIN_ID');
  }
  return issues;
}

/**
 * 一覧 API のページング（API 2.3）。クエリ文字列の数値を受ける。
 * ここは項目（limit・offset）だけで、ほかの項目と合わせた strictObject を作るときに使う。
 */
export function pageQuerySchemaParts(opts: { defaultLimit: number; maxLimit: number }) {
  const intFrom = (min: number, max: number) =>
    z
      .string({ error: 'INVALID_TYPE' })
      .regex(/^\d+$/, { error: 'INVALID_FORMAT' })
      .transform(Number)
      .pipe(z.number().min(min, { error: 'OUT_OF_RANGE' }).max(max, { error: 'OUT_OF_RANGE' }));
  return {
    limit: intFrom(1, opts.maxLimit).optional().default(opts.defaultLimit),
    offset: intFrom(0, 1_000_000).optional().default(0),
  };
}

export function pageQuerySchema(opts: { defaultLimit: number; maxLimit: number }) {
  return z.strictObject(pageQuerySchemaParts(opts));
}
