import type { CsvRowError, ErrorCode, FieldError } from '@app/shared';

export interface AppErrorOptions {
  /** 利用者にそのまま見せられる文。SQL・スタックトレース・パス・内部 ID を入れない。 */
  detail?: string;
  /** VALIDATION_FAILED は項目ごと、CSV_VALIDATION_FAILED は行ごとの一覧。 */
  errors?: (FieldError | CsvRowError)[];
  /** VERSION_CONFLICT の conflict（API 2.5）。 */
  conflict?: unknown;
  /** Retry-After ヘッダーと retryAfterSeconds に使う（429・503・ACCOUNT_LOCKED）。 */
  retryAfterSeconds?: number;
  /** problem の拡張メンバー（例：PROCESS_HAS_TASKS の taskCount）。予約済みのキーは上書きできない。 */
  extensions?: Record<string, unknown>;
  cause?: unknown;
}

/** API が意図して返すエラー。コードから HTTP ステータス・題が決まる（ADR-009）。 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly detail: string | undefined;
  readonly errors: AppErrorOptions['errors'];
  readonly conflict: unknown;
  readonly retryAfterSeconds: number | undefined;
  readonly extensions: Record<string, unknown> | undefined;

  constructor(code: ErrorCode, options: AppErrorOptions = {}) {
    super(
      options.detail ?? code,
      options.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = 'AppError';
    this.code = code;
    this.detail = options.detail;
    this.errors = options.errors;
    this.conflict = options.conflict;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.extensions = options.extensions;
  }
}
