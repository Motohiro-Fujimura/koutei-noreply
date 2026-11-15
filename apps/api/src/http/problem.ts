/**
 * 例外を RFC 9457（Problem Details）＋ code の応答に変換する（ADR-009、API 2.5）。
 * 利用者に出す文（title・detail）は日本語で、内部の情報は入れない。想定外のエラーは requestId だけを示す。
 */
import {
  ERROR_DEFS,
  problemTypeOf,
  statusOf,
  titleOf,
  type ErrorCode,
  type ProblemDetails,
} from '@app/shared';
import { AppError } from './app-error.js';

export interface ProblemResult {
  status: number;
  body: ProblemDetails;
  retryAfterSeconds?: number;
  /** 想定外のエラーか（ログにスタックを残す対象）。 */
  unexpected: boolean;
}

const RESERVED = new Set([
  'type',
  'title',
  'status',
  'detail',
  'instance',
  'code',
  'requestId',
  'errors',
  'conflict',
  'retryAfterSeconds',
]);

const INTERNAL_DETAIL =
  'システムエラーが発生しました。お問い合わせの際は要求 ID をお伝えください。';

function build(
  code: ErrorCode,
  ctx: { requestId: string; instance: string },
  extra: Partial<ProblemDetails> = {},
): ProblemDetails {
  return {
    type: problemTypeOf(code),
    title: titleOf(code),
    status: statusOf(code),
    instance: ctx.instance,
    code,
    requestId: ctx.requestId,
    ...extra,
  };
}

/** Fastify が付ける statusCode（JSON の構文エラー・本文が大きすぎる等）を API のコードに対応させる。 */
function codeFromHttpStatus(status: number): ErrorCode {
  switch (status) {
    case 413:
      // JSON 本文の上限超過。FILE_TOO_LARGE（5MB）は CSV のアップロードが自分で投げる（RV0-012）。
      return 'PAYLOAD_TOO_LARGE';
    case 415:
      return 'UNSUPPORTED_MEDIA_TYPE';
    case 429:
      return 'RATE_LIMITED';
    case 404:
      return 'NOT_FOUND';
    default:
      return 'MALFORMED_REQUEST';
  }
}

function httpStatusOf(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'statusCode' in err) {
    const s = err.statusCode;
    if (typeof s === 'number' && s >= 400 && s < 500) return s;
  }
  return undefined;
}

export function toProblem(
  err: unknown,
  ctx: { requestId: string; instance: string },
): ProblemResult {
  if (err instanceof AppError) {
    const extra: Partial<ProblemDetails> = {};
    if (err.detail !== undefined) extra.detail = err.detail;
    if (err.errors !== undefined) extra.errors = err.errors;
    if (err.conflict !== undefined) extra.conflict = err.conflict;
    if (err.retryAfterSeconds !== undefined) extra.retryAfterSeconds = err.retryAfterSeconds;
    for (const [k, v] of Object.entries(err.extensions ?? {})) {
      if (!RESERVED.has(k)) extra[k] = v;
    }
    const body = build(err.code, ctx, extra);
    const result: ProblemResult = {
      status: body.status,
      body,
      unexpected: err.code === 'INTERNAL_ERROR',
    };
    if (err.retryAfterSeconds !== undefined) result.retryAfterSeconds = err.retryAfterSeconds;
    return result;
  }

  // 生の ZodError はここでは 400 にしない（RV0-010）。入力の検査は parseInput() が AppError に包む。
  // サーバー内部の検査（設定・DB の値など）の失敗は、利用者の誤りではないので 500 として記録する。

  const httpStatus = httpStatusOf(err);
  if (httpStatus !== undefined) {
    const code = codeFromHttpStatus(httpStatus);
    // 本文の細かい理由（構文エラーの位置など）は利用者に返さない。
    const body = build(code, ctx);
    return { status: ERROR_DEFS[code].status, body, unexpected: false };
  }

  const body = build('INTERNAL_ERROR', ctx, { detail: INTERNAL_DETAIL });
  return { status: body.status, body, unexpected: true };
}
