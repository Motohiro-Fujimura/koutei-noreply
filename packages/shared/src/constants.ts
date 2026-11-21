/**
 * 画面とサーバーで共有する定数。
 * 値の根拠は docs/03_design/詳細設計_データ.md（DES-036・044・050）。
 */

/** 書き込みトランザクションの直列化に使う advisory lock のキー（DES-044）。 */
export const WRITE_LOCK_KEY = 7_345_001;
/** 定期処理（purge・backup）の重複起動を防ぐ advisory lock のキー（DES-067）。 */
export const JOB_LOCK_KEY = 7_345_002;
/** CSV 取り込みの確定を、タスク（プロセス）をまたいで同時に 1 本にする advisory lock のキー（RV5-004。API #62・SEC-002）。 */
export const CSV_COMMIT_LOCK_KEY = 7_345_003;

/** 書き込みの待ち・実行の上限（ADR-005、SEC-002）。 */
export const WRITE_LIMITS = {
  lockTimeoutMs: 3_000,
  statementTimeoutMs: 5_000,
  csvCommitStatementTimeoutMs: 60_000,
  idleInTransactionTimeoutMs: 10_000,
  transactionTimeoutMs: 5_000,
  csvCommitTransactionTimeoutMs: 90_000,
  maxConcurrentWrites: 5,
  retryAfterSeconds: 2,
} as const;

/** 日付の許容範囲（設計判断 J-1）。 */
export const DATE_MIN = '2000-01-01';
export const DATE_MAX = '2099-12-31';

/** 文字列の長さの上限（文字数＝コードポイント）。 */
export const MAX_LENGTH = {
  taskName: 100,
  projectName: 100,
  processName: 100,
  categoryName: 50,
  statusName: 30,
  displayName: 50,
  memo: 2_000,
  description: 2_000,
  noticeBody: 1_000,
} as const;

/** 工数・進捗率の範囲（DES-050 (1)）。 */
export const HOURS_MAX = 999.99;
export const PROGRESS_MIN = 0;
export const PROGRESS_MAX = 100;

/** 状態の数の範囲（REQ-016・017）。 */
export const STATUS_COUNT = { min: 2, max: 10 } as const;

/** 期限間近日数の範囲（REQ-043）。 */
export const DUE_SOON_DAYS = { min: 0, max: 14, default: 3 } as const;

/** 設定名（settings.key）。 */
export const SETTING_KEYS = { dueSoonDays: 'due_soon_days' } as const;

/** 匿名化済みの利用者の表示名の接頭辞。通常の登録では使えない（DES-037）。 */
export const ANONYMIZED_NAME_PREFIX = '匿名化済み-';

/** ログイン ID の形式（小文字に正規化した後で検査する）。DB の CHECK と同じ。 */
export const LOGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._@-]{2,63}$/;

/** ログイン失敗時に監査ログへ残す、形式不正の ID の置き換え文字（SEC-013）。 */
export const INVALID_LOGIN_ID_PLACEHOLDER = '(形式不正)';

/** 列挙値（DB の enum 型と同じ値）。 */
export const USER_ROLES = ['admin', 'member', 'viewer'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const HISTORY_ENTITY_TYPES = ['task', 'process'] as const;
export type HistoryEntityType = (typeof HISTORY_ENTITY_TYPES)[number];

export const HISTORY_OPERATIONS = ['create', 'update', 'delete', 'import'] as const;
export type HistoryOperation = (typeof HISTORY_OPERATIONS)[number];

export const IMPORT_STATUSES = ['validated', 'committed', 'discarded'] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** 初期データ（マイグレーション 0005 と同じ内容。テストで一致を確認する）。 */
export const INITIAL_STATUSES = [
  { name: '未対応', isDone: false },
  { name: '対応中', isDone: false },
  { name: '対応済み', isDone: false },
  { name: '確認済み', isDone: false },
  { name: '完了', isDone: true },
] as const;

export const INITIAL_CATEGORIES = ['新規開発', '保守運用', '改善提案'] as const;

/**
 * セッション・ログインの時間と回数（NFR-008・NFR-009、ADR-003、データ編 2.2.2・2.2.3）。
 * 画面（予告・再認証）とサーバーが同じ値を使う。
 */
export const SESSION_LIMITS = {
  /** 無操作の失効（60分）。 */
  idleTimeoutSeconds: 3_600,
  /** 絶対期限（作成から12時間。Q-11 暫定）。 */
  absoluteTimeoutSeconds: 12 * 3_600,
  /** 制限状態（第二要素の確認待ち・パスワード変更待ち・第二要素の登録待ち）のままの上限（15分）。 */
  restrictedTimeoutSeconds: 15 * 60,
  /** last_activity_at の更新の間引き（60秒に1回まで）。 */
  activityUpdateIntervalSeconds: 60,
  /** 重要な管理操作の前の再認証の有効時間（5分。SEC-007）。 */
  reauthValiditySeconds: 5 * 60,
} as const;

/** 連続失敗のロック（5回で15分。パスワード・第二要素・登録コードの誤りを同じ行に数える）。 */
export const LOGIN_LOCK = { maxFailures: 5, lockSeconds: 15 * 60 } as const;

/** 初期パスワードの有効期間（72時間。REQ-058）と、第二要素の登録コードの有効期間（24時間。SEC-001）。 */
export const INITIAL_PASSWORD_VALID_HOURS = 72;
export const ENROLL_CODE_VALID_HOURS = 24;

/**
 * 第二要素の登録コードの長さ（英数字。ハイフン・空白を除いた文字数。RV7-014）。
 * ENROLL_CODE_LENGTH：画面から発行するコード（16文字）。STRONG_ENROLL_CODE_LENGTH：運用 CLI が発行するコード（26文字。表示は4文字ごとのハイフン付き）。
 */
export const ENROLL_CODE_LENGTH = 16;
export const STRONG_ENROLL_CODE_LENGTH = 26;

/** パスワードの長さ（コードポイント。DES-050 (8)）。 */
export const PASSWORD_LENGTH = { min: 12, max: 128 } as const;

/** セッションの状態（API 2.7）。 */
export const SESSION_STATES = [
  'ok',
  'mfa_verification_required',
  'password_change_required',
  'mfa_enrollment_required',
] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** TOTP（RFC 6238。30秒・6桁・SHA-1。前後1区間を許容）。 */
export const TOTP = {
  periodSeconds: 30,
  digits: 6,
  window: 1,
  issuer: '工程管理システム',
} as const;

/** 管理者が伏せ字にした変更履歴の値（DB の ops_redact_history_value が入れる文。データ編 2.10、SEC-093 ②）。 */
export const HISTORY_REDACTED_VALUE = '（管理者が伏せ字にしました）';

/**
 * CSV 出力（#58）の回数の制限としきい値（SEC-098 ③・SEC-003・SEC-006。インクリメント7。PMO 確認待ちの暫定値）。
 *  - perMinute：同じ利用者の1分あたりの出力の上限。超えたら 429 RATE_LIMITED（タスクごとのメモリの固定窓）。
 *  - maxConcurrent：1つのタスク（プロセス）で同時に実行する出力の本数（全利用者の合計）。超えたら 429。
 *    20,000件・メモ最長（2,000文字）の出力は、ローカルの計測で1本あたりメモリを約 330MB 使うため（タスクは 1GB）、
 *    別々の利用者が同時に送ってもメモリを使い切らないよう、全体でも絞る（SEC-098 ②。stg で再測定して決める）。
 *  - daily*：直近24時間の出力の回数・合計の行数。超えたら警報用の構造化ログ（csv_export_threshold）を出すだけで、止めない
 *    （正当な大量出力を止めないため。通知は CloudWatch のメトリクスフィルター）。
 */
export const EXPORT_LIMITS = {
  perMinute: 5,
  maxConcurrent: 2,
  dailyCountAlarm: 30,
  dailyRowsAlarm: 200_000,
} as const;

/**
 * 構造化ログの `securityEvent` の値（ADR-007・SEC-006・SEC-055 ③・SEC-062。CloudWatch Logs のメトリクスフィルターが数える）。
 * 値は増やしてよいが、既存の名前は変えない（アラームの条件になるため）。
 */
export const SECURITY_LOG_EVENTS = [
  'admin_event',
  'account_locked',
  'admin_account_locked',
  'locked_attempt',
  'mfa_failure',
  'reauth_failure',
  'csv_export',
  'csv_export_threshold',
  'rate_limited',
  'service_busy',
  'pwned_check_failed',
  'csp_report_only',
] as const;
export type SecurityLogEvent = (typeof SECURITY_LOG_EVENTS)[number];

/**
 * Content-Security-Policy（基本設計 DES-023・SEC-018・SEC-092 ②・SEC-122）。API の応答（HTML・資産・JSON すべて）に付ける値と、
 * 画面側の確認スクリプト（apps/web/scripts/check-csp.mjs）が読む値の、唯一の定義。名前を変えないこと。
 *
 * 既定はすべて拒否（default-src 'none'）にし、画面が動くために要る取得元だけを明示する。
 *  - script-src・style-src・font-src・connect-src・manifest-src は自分のオリジン（'self'）だけ。インラインのスクリプト・スタイル・
 *    eval・外部の資源を許さない（画面は静的な CSS とバンドルだけを使う。W7-1）。
 *  - img-src 'self' data:：QR コードを画面の中で生成して data: で出すため（SEC-017）。
 *  - base-uri 'none'・object-src 'none'・form-action 'self'・frame-ancestors 'none'：base の差し替え・プラグイン・
 *    フォームの送信先の変更・埋め込みを断つ。
 */
export const CONTENT_SECURITY_POLICY_DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
] as const;

export const CONTENT_SECURITY_POLICY: string = CONTENT_SECURITY_POLICY_DIRECTIVES.join('; ');
