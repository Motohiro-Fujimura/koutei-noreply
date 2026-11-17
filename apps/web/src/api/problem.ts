import { messages } from '../messages';
import type { ConflictInfo, ErrorCode, FieldError, ProblemDetails } from '../shared';

/** API・通信のエラーを画面で扱う型（ADR-009：RFC 9457 + code）。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly title: string;
  readonly detail: string | undefined;
  readonly requestId: string | undefined;
  readonly errors: FieldError[];
  readonly conflict: ConflictInfo | undefined;
  readonly retryAfterSeconds: number | undefined;
  /** PROCESS_HAS_TASKS・STATUS_IN_USE の件数（API 2.6） */
  readonly taskCount: number | undefined;
  /** CSV_VALIDATION_FAILED の拡張：行エラーの総数（`errors` は先頭の一部のことがある。RV5-001） */
  readonly errorCount: number | undefined;
  /** CSV_VALIDATION_FAILED の拡張：`errors` を総数より少なく切り詰めたか */
  readonly errorsTruncated: boolean | undefined;

  constructor(init: {
    status: number;
    code: ErrorCode;
    title: string;
    detail?: string | undefined;
    requestId?: string | undefined;
    errors?: FieldError[] | undefined;
    conflict?: ConflictInfo | undefined;
    retryAfterSeconds?: number | undefined;
    taskCount?: number | undefined;
    errorCount?: number | undefined;
    errorsTruncated?: boolean | undefined;
  }) {
    super(init.title);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.title = init.title;
    this.detail = init.detail;
    this.requestId = init.requestId;
    this.errors = init.errors ?? [];
    this.conflict = init.conflict;
    this.retryAfterSeconds = init.retryAfterSeconds;
    this.taskCount = init.taskCount;
    this.errorCount = init.errorCount;
    this.errorsTruncated = init.errorsTruncated;
  }

  /** ネットワーク断・タイムアウトなど、応答が得られなかった場合。 */
  get isNetworkError(): boolean {
    return this.code === 'NETWORK_ERROR';
  }
}

export function isApiError(value: unknown): value is ApiError {
  return value instanceof ApiError;
}

export function networkError(): ApiError {
  return new ApiError({
    status: 0,
    code: 'NETWORK_ERROR',
    title: messages.error.network.title,
    detail: messages.error.network.body,
  });
}

function fallbackCode(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'MALFORMED_REQUEST';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 429:
      return 'RATE_LIMITED';
    case 503:
      return 'MAINTENANCE';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'UNKNOWN_ERROR';
  }
}

function fallbackTitle(status: number): string {
  switch (status) {
    case 401:
      return messages.error.sessionExpired;
    case 403:
      return messages.error.forbidden.title;
    case 404:
      return messages.error.notFound.title;
    case 429:
      return messages.error.rateLimited;
    case 503:
      return messages.error.maintenance.title;
    default:
      return messages.error.server.title;
  }
}

function isProblemShape(value: unknown): value is ProblemDetails {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['code'] === 'string' && typeof v['title'] === 'string';
}

function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get('Retry-After');
  if (raw === null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/**
 * 失敗した応答を ApiError に変換する。
 * problem+json でない本文（中継装置の HTML など）でも、状態コードから代替の ApiError を作る。
 * 本文の HTML・内部情報は読み取らず、画面にも出さない。
 */
export async function parseErrorResponse(res: Response): Promise<ApiError> {
  const headerRequestId = res.headers.get('X-Request-Id') ?? undefined;
  const retryAfterSeconds = parseRetryAfter(res);
  const contentType = res.headers.get('Content-Type') ?? '';

  if (contentType.includes('json')) {
    try {
      const body: unknown = await res.json();
      if (isProblemShape(body)) {
        const ext: Record<string, unknown> = { ...body };
        return new ApiError({
          status: typeof body.status === 'number' ? body.status : res.status,
          code: body.code,
          title: body.title,
          detail: typeof body.detail === 'string' ? body.detail : undefined,
          requestId: typeof body.requestId === 'string' ? body.requestId : headerRequestId,
          errors: Array.isArray(body.errors) ? body.errors : undefined,
          conflict: body.conflict,
          retryAfterSeconds,
          taskCount: typeof body.taskCount === 'number' ? body.taskCount : undefined,
          errorCount: typeof ext['errorCount'] === 'number' ? ext['errorCount'] : undefined,
          errorsTruncated:
            typeof ext['errorsTruncated'] === 'boolean' ? ext['errorsTruncated'] : undefined,
        });
      }
    } catch {
      // JSON として読めない場合は代替に進む
    }
  }

  return new ApiError({
    status: res.status,
    code: fallbackCode(res.status),
    title: fallbackTitle(res.status),
    requestId: headerRequestId,
    retryAfterSeconds,
  });
}
