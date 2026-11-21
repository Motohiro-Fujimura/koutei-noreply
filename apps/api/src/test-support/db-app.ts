/**
 * DB を使うルート試験（*.db.test.ts）の土台。試験用 DB（koutei_test）に、実際のアプリ（Fastify）を
 * app.inject() で呼ぶ。接続は pnpm test:db（scripts/with-test-db.mjs）が環境変数で渡す。
 *  - app：app_user の接続（実行時のアプリと同じ権限）。
 *  - owner：app_owner の接続（試験の準備と、DB の状態の確認だけに使う）。
 * 利用者はランダムなログイン ID で作り、試験の後も残す（監査ログは追記専用で消せないため）。
 * 安全のため、データベース名に "test" を含まない場合は実行しない。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { DestinationStream } from 'pino';
import { PrismaPg } from '@prisma/adapter-pg';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { UserRole } from '@app/shared';
import { buildApp } from '../app.js';
import { ARGON2_OPTIONS } from '../auth/argon2-params.js';
import { builtinCommonPasswords } from '../auth/common-passwords.js';
import { asBytes, encryptTotpSecret } from '../auth/crypto.js';
import { hashEnrollmentCode } from '../auth/enroll-code.js';
import { createPasswordHasher, type PasswordHasher } from '../auth/password-hasher.js';
import { createPasswordPolicy } from '../auth/password-policy.js';
import type { PwnedChecker } from '../auth/pwned.js';
import type { RateLimiter, SensitiveGate } from '../auth/rate-limit.js';
import { createAuthServices, type ExportLimits } from '../auth/services.js';
import { generateTotpSecret, totpCodeForStep, stepAt } from '../auth/totp.js';
import { loginKeyOf } from '../auth/throttle.js';
import type { Config } from '../config.js';
import { checkDatabase, createPrismaClient } from '../db/client.js';
import { PrismaClient } from '../generated/prisma/client.js';
import { createLogger } from '../logger.js';
import { testConfig } from './config.js';

export const HOST = 'app.test';
export const ORIGIN = `http://${HOST}`;

function assertTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.includes('test')) {
    throw new Error(`試験用ではないデータベースには実行できません（${name}）`);
  }
}

/** 試験用の時計。session の期限などを進めて確かめる。 */
export class TestClock {
  private offsetMs = 0;
  now = (): Date => new Date(Date.now() + this.offsetMs);
  advance(ms: number): void {
    this.offsetMs += ms;
  }
}

/** 試験を速くするための軽い Argon2 のパラメータ（本番のパラメータの検査は別に行う）。 */
export const LIGHT_ARGON2 = { ...ARGON2_OPTIONS, memoryCost: 256, timeCost: 1 } as const;

export interface TestApp {
  app: FastifyInstance;
  config: Config;
  clock: TestClock;
  /** app_owner の接続（準備と確認用）。 */
  owner: PrismaClient;
  hasher: PasswordHasher;
  /** hasher.verify の呼び出し回数（Argon2 の計算がちょうど1回かの確認用）。 */
  verifyCalls: () => number;
  close: () => Promise<void>;
}

export interface TestAppOptions {
  pwned?: PwnedChecker;
  rateLimiter?: RateLimiter;
  /** CSV 出力の回数の制限（既定は数えない）。 */
  exportRateLimiter?: RateLimiter;
  /** 第二要素・再認証の利用者ごとの制限。既定は制限なし（並行の試験で DB 側の防御を確かめるため）。 */
  sensitiveGate?: SensitiveGate;
  configOverrides?: Record<string, string>;
  /** CSV 出力の回数の制限・しきい値（既定は設計の暫定値）。 */
  exportLimits?: ExportLimits;
  /** ログの出力先（指定すると LOG_LEVEL=info で出す。セキュリティ事象のログの確認用）。 */
  logSink?: DestinationStream;
  /** #8 の結果のメモリ保持（ミリ秒）。既定は 0（無効。試験は DB への直接の書き込みをすぐ読むため）。 */
  activeNoticeCacheMs?: number;
}

/** 回数制限をしない（試験の大半は同じ接続元から多数の要求を送るため）。 */
export const NO_RATE_LIMIT: RateLimiter = { hit: () => undefined };
export const NO_SENSITIVE_GATE: SensitiveGate = { enter: () => () => undefined };

export async function createTestApp(options: TestAppOptions = {}): Promise<TestApp> {
  const appUrl = process.env['DATABASE_URL'] ?? '';
  const ownerUrl = process.env['MIGRATION_DATABASE_URL'] ?? '';
  if (!appUrl || !ownerUrl) {
    throw new Error('scripts/with-test-db.mjs 経由で実行してください（pnpm test:db）');
  }
  assertTestDatabase(appUrl);
  assertTestDatabase(ownerUrl);

  const config = testConfig({ DATABASE_URL: appUrl, DB_POOL_MAX: '5', ...options.configOverrides });
  const logger = options.logSink
    ? createLogger({ logLevel: 'info' }, options.logSink)
    : createLogger(config);
  const prisma = createPrismaClient({ databaseUrl: appUrl, poolMax: 5 });
  const owner = new PrismaClient({ adapter: new PrismaPg({ connectionString: ownerUrl }) });
  const clock = new TestClock();

  const real = createPasswordHasher({ params: LIGHT_ARGON2 });
  let calls = 0;
  const hasher: PasswordHasher = {
    ...real,
    verify: (h, p) => {
      calls += 1;
      return real.verify(h, p);
    },
  };

  const services = createAuthServices({
    config,
    logger,
    prisma,
    hasher,
    now: clock.now,
    activeNoticeCacheMs: options.activeNoticeCacheMs ?? 0,
    ...(options.exportLimits === undefined ? {} : { exportLimits: options.exportLimits }),
    rateLimiter: options.rateLimiter ?? NO_RATE_LIMIT,
    exportRateLimiter: options.exportRateLimiter ?? NO_RATE_LIMIT,
    sensitiveGate: options.sensitiveGate ?? NO_SENSITIVE_GATE,
    ...(options.pwned === undefined
      ? {}
      : {
          passwordPolicy: createPasswordPolicy({
            commonPasswords: builtinCommonPasswords(),
            pwned: options.pwned,
          }),
        }),
  });
  const app = buildApp({ config, logger, checkDb: () => checkDatabase(prisma), services });
  await app.ready();

  return {
    app,
    config,
    clock,
    owner,
    hasher,
    verifyCalls: () => calls,
    close: async () => {
      await app.close();
      await prisma.$disconnect();
      await owner.$disconnect();
    },
  };
}

// ---- 要求 ----

export interface Call {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  url: string;
  body?: unknown;
  /** 本文をそのまま送る（multipart など JSON でないもの）。指定したら body は使わない。Content-Type は headers で付ける。 */
  payload?: Buffer | string;
  /** セッション Cookie の値（`__Host-sid=` の右側）。 */
  sid?: string;
  csrf?: string;
  headers?: Record<string, string | undefined>;
  ip?: string;
  /** false にすると Origin を付けない。 */
  origin?: boolean;
}

export interface Reply {
  status: number;
  /** パース済みの本文（空なら null。JSON でない応答〔CSV など〕は文字列のまま）。 */
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で任意の形を読むため
  headers: Record<string, string | string[] | number | undefined>;
  /** 本文のバイト列（CSV の BOM などを確かめる）。 */
  bytes: Buffer;
  /** Set-Cookie から取り出したセッション ID（削除なら ''）。なければ undefined。 */
  sid: string | undefined;
  setCookie: string | undefined;
}

export async function call(t: TestApp, c: Call): Promise<Reply> {
  const headers: Record<string, string> = { host: HOST };
  if (c.origin !== false) headers['origin'] = ORIGIN;
  if (c.sid !== undefined) headers['cookie'] = `__Host-sid=${c.sid}`;
  if (c.csrf !== undefined) headers['x-csrf-token'] = c.csrf;
  for (const [k, v] of Object.entries(c.headers ?? {})) {
    if (v === undefined) delete headers[k];
    else headers[k] = v;
  }
  const opts: InjectOptions = {
    method: c.method,
    url: c.url,
    headers,
    ...(c.payload !== undefined
      ? { payload: c.payload }
      : c.body === undefined
        ? {}
        : { payload: c.body as object }),
    ...(c.ip === undefined ? {} : { remoteAddress: c.ip }),
  };
  const res = await t.app.inject(opts);
  const raw = res.headers['set-cookie'];
  const setCookie = Array.isArray(raw) ? raw[0] : raw;
  const m = setCookie === undefined ? null : /^__Host-sid=([^;]*)/.exec(setCookie);
  const type = String(res.headers['content-type'] ?? '');
  return {
    status: res.statusCode,
    body:
      res.body === '' ? null : type.includes('json') ? (JSON.parse(res.body) as unknown) : res.body,
    bytes: res.rawPayload,
    headers: res.headers,
    sid: m === null ? undefined : (m[1] ?? ''),
    setCookie,
  };
}

// ---- 利用者の準備 ----

export interface TestUser {
  id: string;
  loginId: string;
  displayName: string;
  password: string;
  role: UserRole;
  /** TOTP の秘密（第二要素を登録済みにした管理者だけ）。 */
  totpSecret?: Buffer;
}

export const DEFAULT_PASSWORD = 'Valid-Passw0rd-2026';

export interface UserFixture {
  role?: UserRole;
  password?: string;
  mustChangePassword?: boolean;
  /** 初期パスワードの失効日時（既定：mustChangePassword なら72時間後）。 */
  initialPasswordExpiresAt?: Date | null;
  isActive?: boolean;
  /** 第二要素を登録済みにする（管理者）。 */
  enrolled?: boolean;
  /** 登録コード（平文）を発行して HMAC を保存する。 */
  enrollCode?: { code: string; expiresAt?: Date };
}

let counter = 0;

export function uniqueSuffix(): string {
  counter += 1;
  return `${randomBytes(3).toString('hex')}${counter}`;
}

export async function createUser(t: TestApp, f: UserFixture = {}): Promise<TestUser> {
  const role = f.role ?? 'member';
  const suffix = uniqueSuffix();
  const loginId = `t-${suffix}`;
  const displayName = `試験-${suffix}`;
  const password = f.password ?? DEFAULT_PASSWORD;
  const must = f.mustChangePassword ?? false;
  const id = randomUUID();
  const totpSecret = f.enrolled === true ? generateTotpSecret() : undefined;
  await t.owner.user.create({
    data: {
      id,
      loginId,
      displayName,
      role,
      isActive: f.isActive ?? true,
      passwordHash: await t.hasher.hash(password),
      mustChangePassword: must,
      initialPasswordExpiresAt: must
        ? f.initialPasswordExpiresAt === undefined
          ? new Date(Date.now() + 72 * 3_600_000)
          : f.initialPasswordExpiresAt
        : null,
      ...(totpSecret === undefined
        ? {}
        : {
            totpSecretEnc: asBytes(
              encryptTotpSecret(totpSecret, id, {
                keys: t.config.auth.totpKeys,
                currentKeyId: t.config.auth.totpKeyId,
              }),
            ),
            totpEnrolledAt: new Date(),
          }),
      ...(f.enrollCode === undefined
        ? {}
        : {
            mfaEnrollCodeHash: asBytes(
              hashEnrollmentCode(t.config.auth.enrollCodeHmacKey, f.enrollCode.code),
            ),
            mfaEnrollCodeExpiresAt: f.enrollCode.expiresAt ?? new Date(Date.now() + 24 * 3_600_000),
          }),
    },
  });
  return {
    id,
    loginId,
    displayName,
    password,
    role,
    ...(totpSecret === undefined ? {} : { totpSecret }),
  };
}

/** 現在の時計で、前後 offsetSteps 区間ずれた TOTP のコード。 */
export function totpAt(t: TestApp, secret: Buffer, offsetSteps = 0): string {
  return totpCodeForStep(secret, stepAt(t.clock.now().getTime()) + offsetSteps);
}

export interface LoggedIn {
  sid: string;
  csrf: string;
  session: any; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で任意の形を読むため
}

/** パスワードでログインして、セッションを得る（第二要素・パスワード変更は行わない）。 */
export async function login(t: TestApp, u: TestUser, password = u.password): Promise<LoggedIn> {
  const r = await call(t, {
    method: 'POST',
    url: '/api/v1/auth/login',
    body: { loginId: u.loginId, password },
  });
  if (r.status !== 200 || r.sid === undefined) {
    throw new Error(`ログインに失敗しました（${r.status} ${String(r.body?.code)}）`);
  }
  return { sid: r.sid, csrf: r.body.csrfToken as string, session: r.body };
}

/** 登録済みの管理者で、ログイン → 第二要素の確認まで済ませる（状態 ok。直後の5分は再認証済み）。 */
export async function loginAdmin(t: TestApp, u: TestUser): Promise<LoggedIn> {
  if (u.totpSecret === undefined) throw new Error('第二要素を登録済みの管理者が必要です');
  const l = await login(t, u);
  const v = await call(t, {
    method: 'POST',
    url: '/api/v1/auth/mfa/verify',
    sid: l.sid,
    csrf: l.csrf,
    body: { code: totpAt(t, u.totpSecret) },
  });
  if (v.status !== 200 || v.sid === undefined) {
    throw new Error(`第二要素の確認に失敗しました（${v.status} ${String(v.body?.code)}）`);
  }
  return { sid: v.sid, csrf: v.body.csrfToken as string, session: v.body };
}

/** 状態を変えるため、時計を進める（ミリ秒）。 */
export function advance(t: TestApp, ms: number): void {
  t.clock.advance(ms);
}

export { loginKeyOf };

/** BigInt（監査ログの id など）を含む行を、文字列に直して検査するための JSON 化。 */
export function dump(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
}
