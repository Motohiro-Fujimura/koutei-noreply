// 試験用データベース（koutei_test）に向けてコマンドを実行する。
//   node scripts/with-test-db.mjs prisma migrate deploy
//   node scripts/with-test-db.mjs vitest run --config vitest.db.config.ts
// TEST_DATABASE_URL・TEST_MIGRATION_DATABASE_URL を、通常の名前（DATABASE_URL・MIGRATION_DATABASE_URL）に
// 差し替えて子プロセスに渡す。接続文字列（パスワードを含む）は表示しない。
// 環境変数が未設定なら apps/api/.env（git 管理外）から読む。CI では環境変数で渡す。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const envFile = resolve(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const testUrl = process.env.TEST_DATABASE_URL;
const testMigrationUrl = process.env.TEST_MIGRATION_DATABASE_URL;
if (!testUrl || !testMigrationUrl) {
  console.error(
    'TEST_DATABASE_URL と TEST_MIGRATION_DATABASE_URL が必要です（scripts/db-setup-dev.ps1 を実行してください）',
  );
  process.exit(2);
}

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error('実行するコマンドを指定してください');
  process.exit(2);
}

const child = spawn(['pnpm', 'exec', cmd, ...args].join(' '), {
  cwd: root,
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    DATABASE_URL: testUrl,
    MIGRATION_DATABASE_URL: testMigrationUrl,
    SHADOW_DATABASE_URL: '',
  },
});
child.on('exit', (code) => process.exit(code ?? 1));
