/**
 * 開発用の初期データ（pnpm --filter @app/api db:seed）。**本番・stg では実行しない**。
 *
 * 状態・区分・期限間近日数の初期データはマイグレーション 0005 に入っている（全環境共通）。
 * ここでは開発用の最初の管理者だけを作る（ADR-003、設計 2.5）。
 *  - パスワードと第二要素の登録コードは実行のたびに乱数で生成する。コードにも .env.example にも書かない。
 *  - 登録コードは HMAC（鍵は ENROLL_CODE_HMAC_KEY）だけを DB に保存する。管理者が登録コードなしで第二要素を
 *    登録できる状態は作らない（SEC-001・SEC-049 ②）。
 *  - パスワードと登録コードの平文は画面・ログに出さず、git 管理外の apps/api/secrets/dev-admin.txt にだけ書く。
 *  - 本番の最初の管理者は、運用担当者が CLI（bootstrap-admin）から DB 関数 ops_create_first_admin() を呼んで作る。
 *    この seed は使わない。
 *  - 有効な管理者がすでにいれば何もしない。ただし `--reset-dev-admin`（または RESET_DEV_ADMIN=1）を付けると、
 *    dev-admin のパスワード・期限・登録コードを作り直す（72時間の期限切れの後の復旧。RV0-019）。
 * 接続は MIGRATION_DATABASE_URL（app_owner）。app_user には users への書き込み経路を増やさない。
 */
import { randomInt } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { hash } from '@node-rs/argon2';
import { PrismaPg } from '@prisma/adapter-pg';
import { ARGON2_OPTIONS } from '../../src/auth/argon2-params.js';
import { asBytes } from '../../src/auth/crypto.js';
import { generateEnrollmentCode, hashEnrollmentCode } from '../../src/auth/enroll-code.js';
import { loginKeyOf } from '../../src/auth/throttle.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';

export { ARGON2_OPTIONS };

const LOGIN_ID = 'dev-admin';
const DISPLAY_NAME = '開発用管理者';
const CREDENTIALS_FILE = resolve(import.meta.dirname, '../../secrets/dev-admin.txt');
const HOUR_MS = 3_600_000;

const LETTERS = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const DIGITS = '23456789';

/** 24 文字。英字と数字を必ず含む（パスワード規則 12〜128 文字・英字と数字）。 */
export function generateDevPassword(length = 24): string {
  const all = LETTERS + DIGITS;
  const pick = (set: string): string => set.charAt(randomInt(set.length));
  const chars = [pick(LETTERS), pick(DIGITS)];
  while (chars.length < length) chars.push(pick(all));
  // Fisher-Yates（先頭が必ず英字・2文字目が数字、という並びを避ける）
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j] as string, chars[i] as string];
  }
  return chars.join('');
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * 接続先が開発・試験用か（SEC-049）。NODE_ENV の設定漏れで stg・本番の DB に管理者を作らないための許可リスト：
 * ホストが localhost 系、かつデータベース名が `_dev`・`_test` で終わる。それ以外は ALLOW_DEV_SEED=1 のときだけ。
 * 接続文字列のクエリ `?host=`・`?hostaddr=` は、ホスト名を上書きして許可リストをすり抜けられるため、
 * ALLOW_DEV_SEED=1 でも拒否する。接続文字列（パスワードを含む）は理由の文に含めない。
 */
export function checkSeedTarget(
  url: string,
  env: Record<string, string | undefined>,
): { allowed: true } | { allowed: false; reason: string } {
  let host: string;
  let db: string;
  try {
    const u = new URL(url);
    if (u.searchParams.has('host') || u.searchParams.has('hostaddr')) {
      return {
        allowed: false,
        reason:
          '接続文字列のクエリに host・hostaddr があるため、接続先を確認できず、seed を実行しません',
      };
    }
    host = u.hostname;
    db = u.pathname.replace(/^\//, '');
  } catch {
    return { allowed: false, reason: '接続文字列を解釈できないため、seed を実行しません' };
  }
  if (env['ALLOW_DEV_SEED'] === '1') return { allowed: true };
  if (LOCAL_HOSTS.has(host) && /_(dev|test)$/.test(db)) return { allowed: true };
  return {
    allowed: false,
    reason:
      '接続先が開発用ではない（localhost のデータベース名が _dev／_test で終わる必要があります）ため、' +
      'seed を実行しません。意図した接続先なら ALLOW_DEV_SEED=1 を付けてください',
  };
}

export interface DevAdminCredentials {
  loginId: string;
  initialPassword: string;
  /** 第二要素の登録コード（平文。24時間有効・一回限り）。ファイルにだけ書く。 */
  enrollmentCode: string;
  action: 'created' | 'reset';
}

/** seed が使う DB の窓口（通常の接続でもトランザクションでもよい。試験でロールバックするため）。 */
export type SeedDb = Pick<PrismaClient, 'user' | 'session' | '$executeRaw'>;

export interface ProvisionOptions {
  /** 登録コードの HMAC の鍵（ENROLL_CODE_HMAC_KEY。32 バイト以上）。 */
  enrollCodeKey: Buffer;
  /** ログイン試行の HMAC の鍵（あれば、dev-admin のロックを解除する）。 */
  loginKey?: Buffer | undefined;
  /** dev-admin がすでにいるとき、パスワード・期限・登録コードを作り直す。 */
  reset: boolean;
  /** 試験用：ハッシュの計算を差し替える（軽いパラメータ）。 */
  hashPassword?: (password: string) => Promise<string>;
  now?: Date;
  /** 何もしなかった理由の通知（RV1-013：「有効な管理者がいる」と「dev-admin が無効」で案内を変えるため）。 */
  onSkip?: (reason: SkipReason) => void;
}

export type SkipReason = 'active_admin_exists' | 'dev_admin_inactive';

/**
 * 開発用の管理者を作る（または作り直す）。何もしなかったときは null。
 *  - 有効な管理者がいて、作り直しの指定がなければ何もしない。
 *  - 作り直しは dev-admin だけが対象：パスワード・72時間の期限・登録コードを新しくし、第二要素・セッション・
 *    ロックを消す。ほかの管理者には触れない。
 */
export async function provisionDevAdmin(
  prisma: SeedDb,
  options: ProvisionOptions,
): Promise<DevAdminCredentials | null> {
  const now = options.now ?? new Date();
  const activeAdmins = await prisma.user.count({ where: { role: 'admin', isActive: true } });
  const devAdmin = await prisma.user.findUnique({
    where: { loginId: LOGIN_ID },
    select: { id: true, role: true, anonymizedAt: true },
  });
  const canReset = options.reset && devAdmin !== null && devAdmin.anonymizedAt === null;
  if (activeAdmins > 0 && !canReset) {
    options.onSkip?.('active_admin_exists');
    return null;
  }
  if (devAdmin !== null && !canReset && activeAdmins === 0) {
    // 有効な管理者がいない（dev-admin が無効化されている）。作り直しの指定がなければ触れない。
    options.onSkip?.('dev_admin_inactive');
    return null;
  }

  const password = generateDevPassword();
  const enrollmentCode = generateEnrollmentCode();
  const passwordHash = await (options.hashPassword ?? ((p) => hash(p, ARGON2_OPTIONS)))(password);
  const credentials = {
    passwordHash,
    mustChangePassword: true,
    initialPasswordExpiresAt: new Date(now.getTime() + 72 * HOUR_MS),
    mfaEnrollCodeHash: asBytes(hashEnrollmentCode(options.enrollCodeKey, enrollmentCode)),
    mfaEnrollCodeExpiresAt: new Date(now.getTime() + 24 * HOUR_MS),
  };

  if (devAdmin === null) {
    await prisma.user.create({
      data: { loginId: LOGIN_ID, displayName: DISPLAY_NAME, role: 'admin', ...credentials },
    });
    return { loginId: LOGIN_ID, initialPassword: password, enrollmentCode, action: 'created' };
  }

  await prisma.user.update({
    where: { id: devAdmin.id },
    data: {
      ...credentials,
      role: 'admin',
      isActive: true,
      passwordChangedAt: null,
      totpSecretEnc: null,
      totpEnrolledAt: null,
      totpLastStep: null,
      mfaEnrollCodeIssuedById: null,
      version: { increment: 1 },
      updatedAt: now,
    },
  });
  await prisma.session.deleteMany({ where: { userId: devAdmin.id } });
  if (options.loginKey !== undefined) {
    const key = loginKeyOf(options.loginKey, LOGIN_ID);
    await prisma.$executeRaw`DELETE FROM login_throttles WHERE login_key = ${key}`;
  }
  return { loginId: LOGIN_ID, initialPassword: password, enrollmentCode, action: 'reset' };
}

function writeCredentialsFile(c: DevAdminCredentials): void {
  mkdirSync(dirname(CREDENTIALS_FILE), { recursive: true });
  writeFileSync(
    CREDENTIALS_FILE,
    [
      '# 開発用の初期管理者（seed のたびに新しく作る。git 管理外。共有しない）',
      `loginId: ${c.loginId}`,
      `initialPassword: ${c.initialPassword}`,
      '# 第二要素の登録コード（24時間有効・一回限り。初期パスワードとは別に使う）',
      `enrollmentCode: ${c.enrollmentCode}`,
      '',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o600 },
  );
  try {
    chmodSync(CREDENTIALS_FILE, 0o600);
  } catch {
    // Windows では権限ビットが効かない。無視する。
  }
}

function keyFromEnv(name: string): Buffer | undefined {
  const v = process.env[name];
  if (v === undefined || v === '') return undefined;
  const key = Buffer.from(v, 'base64');
  return key.length >= 32 ? key : undefined;
}

async function main(): Promise<void> {
  try {
    process.loadEnvFile(resolve(import.meta.dirname, '../../.env'));
  } catch {
    // .env が無ければ環境変数をそのまま使う。
  }
  if (process.env['NODE_ENV'] === 'production') {
    throw new Error('開発用の seed は本番では実行できません');
  }
  const url = process.env['MIGRATION_DATABASE_URL'];
  if (!url) throw new Error('MIGRATION_DATABASE_URL が必要です（scripts/db-setup-dev.ps1）');
  const guard = checkSeedTarget(url, process.env);
  if (!guard.allowed) throw new Error(guard.reason);

  const enrollCodeKey = keyFromEnv('ENROLL_CODE_HMAC_KEY');
  if (enrollCodeKey === undefined) {
    throw new Error(
      'ENROLL_CODE_HMAC_KEY が必要です（node apps/api/scripts/add-dev-auth-keys.mjs で .env に追加できます）',
    );
  }
  const reset =
    process.argv.includes('--reset-dev-admin') || process.env['RESET_DEV_ADMIN'] === '1';

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    let skipReason: SkipReason | undefined;
    const result = await provisionDevAdmin(prisma, {
      enrollCodeKey,
      loginKey: keyFromEnv('LOGIN_KEY_HMAC_KEY'),
      reset,
      onSkip: (r) => {
        skipReason = r;
      },
    });
    if (result === null) {
      process.stdout.write(
        skipReason === 'dev_admin_inactive'
          ? '有効な管理者がいません（開発用の管理者が無効化されています）。作り直すには --reset-dev-admin を付けて実行してください。\n'
          : '有効な管理者がすでにいるため、開発用の管理者は作成しませんでした（作り直すには --reset-dev-admin）。\n',
      );
      return;
    }
    writeCredentialsFile(result);
    process.stdout.write(
      `開発用の管理者（${result.loginId}）を${result.action === 'created' ? '作成' : '作り直'}しました。` +
        `初期パスワードと第二要素の登録コードは ${CREDENTIALS_FILE} にあります（画面・ログには出しません）。\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

// テストから関数だけ読み込めるよう、直接実行されたときだけ main を動かす。
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  main().catch((err: unknown) => {
    process.stderr.write(
      `seed に失敗しました：${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
