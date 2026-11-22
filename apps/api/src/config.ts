/**
 * 環境変数からの設定の読み込み。起動時に zod で検査し、不足・不正があれば起動しない
 * （基本設計 6章「設定・シークレット管理」）。
 *
 * 秘密の値（DB のパスワードなど）は環境変数から読み、エラーメッセージ・ログに値を出さない。
 */
import { resolve } from 'node:path';
import { z } from 'zod';

const booleanString = z
  .enum(['true', 'false', '1', '0', 'on', 'off'])
  .transform((v) => v === 'true' || v === '1' || v === 'on');

const databaseUrl = z
  .string()
  .min(1)
  .refine((v) => /^postgres(ql)?:\/\//.test(v), {
    error: 'postgresql:// で始まる接続文字列が必要です',
  });

/**
 * 厳密な base64（標準の文字集合・パディングあり）か。Buffer.from(v, 'base64') は base64 でない文字を読み飛ばすため、
 * 取り違えた値（別の形式・途中の文字化け）でも 32 バイトになれば通ってしまう（SEC-058）。
 * 形式を検査し、復号して符号化し直すと元に戻ること（正規の表記）まで確かめる。
 */
export function decodeStrictBase64(v: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v) || v.length % 4 !== 0) return null;
  const buf = Buffer.from(v, 'base64');
  return buf.toString('base64') === v ? buf : null;
}

/** base64 の鍵（復号後 32 バイト以上）。値は検査の失敗メッセージにも出さない。 */
const secretKeyBase64 = z
  .string()
  .min(1)
  .transform((v, ctx) => {
    const buf = decodeStrictBase64(v);
    if (buf === null) {
      ctx.addIssue({ code: 'custom', message: '正しい base64（パディングあり）ではありません' });
      return z.NEVER;
    }
    return buf;
  })
  .refine((b) => b.length >= 32, { error: 'base64 で復号後 32 バイト以上の鍵が必要です' });

/**
 * TOTP の秘密の暗号鍵の一覧。`鍵ID:base64` をカンマ区切り（鍵の更新に対応。データ編 2.2.1）。
 * 鍵 ID は 1〜255、鍵は復号後ちょうど 32 バイト（AES-256）。
 */
const totpKeyList = z
  .string()
  .min(1)
  .transform((v, ctx) => {
    const keys = new Map<number, Buffer>();
    for (const part of v.split(',')) {
      const [id, b64, ...rest] = part.trim().split(':');
      const keyId = Number(id);
      const key = decodeStrictBase64(b64 ?? '');
      if (
        rest.length > 0 ||
        !Number.isInteger(keyId) ||
        keyId < 1 ||
        keyId > 255 ||
        key === null ||
        key.length !== 32
      ) {
        ctx.addIssue({
          code: 'custom',
          message: '鍵ID:base64（32 バイトの鍵）の形式で指定してください',
        });
        return z.NEVER;
      }
      // 同じ鍵 ID の重複は、後の値で黙って上書きされて鍵の取り違えに気づけない（RV1-016(b)）。
      if (keys.has(keyId)) {
        ctx.addIssue({ code: 'custom', message: '鍵 ID が重複しています' });
        return z.NEVER;
      }
      keys.set(keyId, key);
    }
    return keys;
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** 実行時のアプリのロール（app_user）の接続文字列。 */
  DATABASE_URL: databaseUrl,
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** ALB など、信頼する前段の数（SEC-004。X-Forwarded-For の右端の値だけを使う）。 */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  /** 監査ログに接続元 IP を残すか（Q-07。不可なら off）。 */
  AUDIT_LOG_IP: booleanString.default(true),
  /** 保守モード（/api/v1 の全 API が 503 MAINTENANCE）。 */
  MAINTENANCE_MODE: booleanString.default(false),
  /** ログイン試行（login_throttles）の HMAC の鍵。登録コードの鍵とは別（データ編 2.2.3）。Secrets Manager から注入。 */
  LOGIN_KEY_HMAC_KEY: secretKeyBase64,
  /** 第二要素の登録コードの HMAC の鍵（データ編 2.2.1）。Secrets Manager から注入。 */
  ENROLL_CODE_HMAC_KEY: secretKeyBase64,
  /** TOTP の秘密の暗号鍵（AES-256-GCM）。Secrets Manager から注入。 */
  TOTP_ENCRYPTION_KEYS: totpKeyList,
  /** 新しく暗号化するときに使う鍵 ID。 */
  TOTP_ENCRYPTION_KEY_ID: z.coerce.number().int().min(1).max(255).default(1),
  /** Host と違うが同一オリジンとして扱う Origin（カンマ区切り。開発の例外用。通常は空）。 */
  ALLOWED_ORIGINS: z.string().default(''),
  /** 漏えいパスワードの照会（Pwned Passwords。ADR-003、Q-06）。発注者が不可とした場合は off。 */
  PWNED_PASSWORDS_ENABLED: booleanString.default(true),
  PWNED_PASSWORDS_URL: z.url().default('https://api.pwnedpasswords.com/range/'),
  /** 同梱の一覧（921件）に足す、任意の「よく使われるパスワード」の一覧ファイル（1行1件）。同梱はしない。基準は同梱の一覧と Pwned Passwords の照会（SEC-054 / RV7-019、ADR-003）。 */
  COMMON_PASSWORDS_FILE: z.string().min(1).optional(),
  /** 画面のビルド ID との突き合わせ用（GET /sync の buildId。ADR-006）。 */
  BUILD_ID: z.string().min(1).max(64).default('dev'),
  /** CSP を拒否せず報告だけにする（画面の誤りで動かなくなったときの一時的な切り替え。SEC-092 ②）。 */
  CSP_REPORT_ONLY: booleanString.default(false),
  /**
   * 画面（apps/web の dist）を API から配信するときの、dist のフォルダ（index.html を含む）。未設定なら配信しない
   * （開発は Vite の開発サーバーが画面を配る。RV6-004・SEC-115）。
   */
  WEB_DIST_DIR: z.string().min(1).optional(),
});

export interface AuthConfig {
  loginKeyHmacKey: Buffer;
  enrollCodeHmacKey: Buffer;
  /** 鍵 ID → 鍵（32 バイト）。 */
  totpKeys: ReadonlyMap<number, Buffer>;
  totpKeyId: number;
  allowedOrigins: readonly string[];
  pwnedPasswordsEnabled: boolean;
  pwnedPasswordsUrl: string;
  commonPasswordsFile: string | undefined;
}

export type Config = {
  nodeEnv: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  databaseUrl: string;
  dbPoolMax: number;
  trustProxyHops: number;
  auditLogIp: boolean;
  maintenanceMode: boolean;
  buildId: string;
  cspReportOnly: boolean;
  /** 画面の dist のフォルダ（絶対パス）。undefined なら画面は配信しない。 */
  webDistDir: string | undefined;
  auth: AuthConfig;
};

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`設定が正しくありません：${problems.join('、')}`);
    this.name = 'ConfigError';
  }
}

/**
 * 本番だけの追加の検査（SEC-055・SEC-058）。既定値に頼らず、明示した安全な設定だけで起動させる。
 * 値そのものは含めず、項目名と理由だけを返す。
 */
function productionProblems(e: z.infer<typeof envSchema>, env: NodeJS.ProcessEnv): string[] {
  const problems: string[] = [];
  // Origin の例外は開発用。本番で誤って設定すると Origin の検査（SEC-014）が弱まる。
  if (e.ALLOWED_ORIGINS.trim() !== '') {
    problems.push('ALLOWED_ORIGINS（本番では空にしてください）');
  }
  // 外部への送信の可否は発注者の回答（Q-06）で決まる。既定値に任せず、明示する。
  if (env['PWNED_PASSWORDS_ENABLED'] === undefined || env['PWNED_PASSWORDS_ENABLED'] === '') {
    problems.push('PWNED_PASSWORDS_ENABLED（本番では true か false を明示してください）');
  }
  if (new URL(e.PWNED_PASSWORDS_URL).protocol !== 'https:') {
    problems.push('PWNED_PASSWORDS_URL（本番では https: だけを使えます）');
  }
  // 旧い画面の検知（GET /sync の buildId。ADR-006）。未設定の既定（dev）のままだと、デプロイしても画面が新しい版に気づけない。
  // 本番ではデプロイの設定に含めて必須にする（API 2.4、インクリメント4のセキュリティ監査 3.2）。
  if (env['BUILD_ID'] === undefined || env['BUILD_ID'].trim() === '' || e.BUILD_ID === 'dev') {
    problems.push('BUILD_ID（本番では dev 以外の版の識別子を明示してください）');
  }
  return problems;
}

/** 値そのものは含めず、項目名と理由だけを返す（秘密の値の漏えい防止）。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${String(i.path[0] ?? '?')}（${i.message}）`);
    throw new ConfigError(problems);
  }
  const e = result.data;
  const problems: string[] = [];
  if (!e.TOTP_ENCRYPTION_KEYS.has(e.TOTP_ENCRYPTION_KEY_ID)) {
    problems.push('TOTP_ENCRYPTION_KEY_ID（TOTP_ENCRYPTION_KEYS にない鍵 ID です）');
  }
  // 2つの HMAC の鍵は別の値にする（一方の漏えいが他方に及ばないように。データ編 2.2.1・2.2.3、SEC-058）。
  if (e.LOGIN_KEY_HMAC_KEY.equals(e.ENROLL_CODE_HMAC_KEY)) {
    problems.push('ENROLL_CODE_HMAC_KEY（LOGIN_KEY_HMAC_KEY と同じ値にできません）');
  }
  if (e.NODE_ENV === 'production') problems.push(...productionProblems(e, env));
  if (problems.length > 0) throw new ConfigError(problems);
  return {
    nodeEnv: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    dbPoolMax: e.DB_POOL_MAX,
    trustProxyHops: e.TRUST_PROXY_HOPS,
    auditLogIp: e.AUDIT_LOG_IP,
    maintenanceMode: e.MAINTENANCE_MODE,
    buildId: e.BUILD_ID,
    cspReportOnly: e.CSP_REPORT_ONLY,
    webDistDir: e.WEB_DIST_DIR === undefined ? undefined : resolve(e.WEB_DIST_DIR),
    auth: {
      loginKeyHmacKey: e.LOGIN_KEY_HMAC_KEY,
      enrollCodeHmacKey: e.ENROLL_CODE_HMAC_KEY,
      totpKeys: e.TOTP_ENCRYPTION_KEYS,
      totpKeyId: e.TOTP_ENCRYPTION_KEY_ID,
      allowedOrigins: e.ALLOWED_ORIGINS.split(',')
        .map((o) => o.trim())
        .filter((o) => o !== ''),
      pwnedPasswordsEnabled: e.PWNED_PASSWORDS_ENABLED,
      pwnedPasswordsUrl: e.PWNED_PASSWORDS_URL,
      commonPasswordsFile: e.COMMON_PASSWORDS_FILE,
    },
  };
}
