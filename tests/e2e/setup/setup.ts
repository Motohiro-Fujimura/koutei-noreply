/**
 * E2E 専用 DB の作り直し：作成（既にあれば削除して作り直す）→ マイグレーション → 初期データ。
 *
 *   pnpm e2e:setup                        koutei_e2e を作り直して初期データを入れる
 *   pnpm e2e:setup --db=koutei_perf        負荷用 DB を作るだけ（マイグレーションまで。データは tests/perf で入れる）
 *   pnpm e2e:setup --keep-db              DB は消さず、マイグレーションと初期データだけ（利用者が重複するため通常は使わない）
 *
 * 安全：DROP・CREATE するのは koutei_e2e・koutei_perf だけ（許可リスト）。開発 DB・試験用 DB・本番・stg には触れない。
 * DB の作成だけスーパーユーザーが要る：ルートの .env（git 管理外）の PG_SUPERUSER_PASSWORD か、環境変数 PG_SUPERUSER_PASSWORD
 * を使う（値は表示しない）。それ以外の DB 接続は apps/api/.env の app_owner・app_user のパスワードを借りる。
 * 実行は apps/api から（tsx を使うため）：pnpm の e2e:setup がそうしている。
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  ALLOWED_RESET_DB_NAMES,
  API_DIR,
  E2E_DB_NAME,
  ENV_FILE,
  REPO_ROOT,
  STATE_FILE,
  e2eDatabaseUrls,
  hostnameOf,
  parseEnvFile,
  psqlEnv,
} from '../support/env.js';
import { seed } from './seed.js';

const args = process.argv.slice(2);
const dbArg = args.find((a) => a.startsWith('--db='))?.slice('--db='.length) ?? E2E_DB_NAME;
const keepDb = args.includes('--keep-db');

if (!ALLOWED_RESET_DB_NAMES.includes(dbArg)) {
  throw new Error(`作り直せるのは ${ALLOWED_RESET_DB_NAMES.join('・')} だけです（指定：${dbArg}）`);
}
// 許可リストを通った名前だけを SQL に入れる（識別子として安全な文字だけ）
if (!/^[a-z0-9_]+$/.test(dbArg)) throw new Error('DB 名が不正です');

const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

function findPsql(): string {
  const candidates = [
    process.env['PSQL_PATH'],
    'C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe',
    'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe',
    'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe',
  ];
  for (const c of candidates) if (c && existsSync(c)) return c;
  return 'psql'; // PATH にあれば使う
}

function recreateDatabase(db: string): void {
  // psql のホスト・ポートは、マイグレーションや初期データと同じ接続文字列から取る（PGHOST と食い違わない。SECT-002）
  const target = new URL(e2eDatabaseUrls(db).ownerUrl);
  const host = hostnameOf(target.href);
  const port = target.port || '5432';
  const superPw =
    process.env['PG_SUPERUSER_PASSWORD'] ??
    parseEnvFile(resolve(REPO_ROOT, '.env'))['PG_SUPERUSER_PASSWORD'];
  if (!superPw) {
    throw new Error(
      'DB の作成にはスーパーユーザーのパスワードが要ります（ルートの .env の PG_SUPERUSER_PASSWORD、または環境変数）',
    );
  }
  // scripts/db/roles.sql と同じ設定。ロールのパスワードは変えない（開発 DB の接続を壊さないため）
  const sql = `
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${db}' AND pid <> pg_backend_pid();
DROP DATABASE IF EXISTS ${db};
CREATE DATABASE ${db} OWNER app_owner ENCODING 'UTF8' TEMPLATE template0 LC_COLLATE 'C' LC_CTYPE 'C';
ALTER DATABASE ${db} SET timezone = 'UTC';
ALTER DATABASE ${db} SET default_transaction_isolation = 'read committed';
REVOKE ALL ON DATABASE ${db} FROM PUBLIC;
GRANT CONNECT ON DATABASE ${db} TO app_user, app_backup, app_ops, app_bootstrap, app_purge;
`;
  const r = spawnSync(
    findPsql(),
    [
      '-h',
      host,
      '-p',
      port,
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, env: psqlEnv(process.env, superPw), encoding: 'utf8' },
  );
  if (r.status !== 0) {
    // 接続文字列を使っていないので、標準エラーにパスワードは含まれない
    throw new Error(`DB の作成に失敗しました：${(r.stderr || String(r.error)).trim()}`);
  }
}

function ensureKeyFile(): void {
  if (existsSync(ENV_FILE)) return;
  const key = (): string => randomBytes(32).toString('base64');
  const lines = [
    '# E2E 専用の認証用の鍵（pnpm e2e:setup が乱数で作る。git 管理外。本物の鍵ではない）',
    `LOGIN_KEY_HMAC_KEY=${key()}`,
    `ENROLL_CODE_HMAC_KEY=${key()}`,
    `TOTP_ENCRYPTION_KEYS=1:${key()}`,
    'TOTP_ENCRYPTION_KEY_ID=1',
    'PWNED_PASSWORDS_ENABLED=false',
    '',
  ];
  mkdirSync(dirname(ENV_FILE), { recursive: true });
  writeFileSync(ENV_FILE, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
}

function migrate(db: string): void {
  const { ownerUrl } = e2eDatabaseUrls(db);
  const r = spawnSync(
    process.execPath,
    [resolve(API_DIR, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'],
    {
      cwd: API_DIR,
      stdio: 'inherit',
      // prisma.config.ts は MIGRATION_DATABASE_URL を読む。環境変数は .env より優先される（開発 DB を向かない）
      env: {
        ...process.env,
        MIGRATION_DATABASE_URL: ownerUrl,
        DATABASE_URL: ownerUrl,
        SHADOW_DATABASE_URL: '',
      },
    },
  );
  if (r.status !== 0) throw new Error('マイグレーションに失敗しました');
}

async function main(): Promise<void> {
  e2eDatabaseUrls(dbArg); // 接続情報と DB 名の確認（足りなければここで止まる）
  ensureKeyFile();
  // 使った TOTP の区間の記録は、新しいアカウントを作るので捨てる
  rmSync(resolve(dirname(STATE_FILE), 'totp-steps.json'), { force: true });
  if (!keepDb) {
    log(`1/3 データベース ${dbArg} を作り直します`);
    recreateDatabase(dbArg);
  }
  log('2/3 マイグレーションを適用します');
  migrate(dbArg);
  if (dbArg === E2E_DB_NAME) {
    log('3/3 初期データ（試験用アカウント・プロジェクト・タスク）を入れます');
    const state = await seed();
    log(
      `完了：アカウント ${Object.keys(state.accounts).length} 件、プロジェクト 3 件（tests/e2e/.state/accounts.json。git 管理外）`,
    );
  } else {
    log('3/3 負荷用 DB には初期データを入れません（tests/perf で入れます）');
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `e2e:setup に失敗しました：${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
