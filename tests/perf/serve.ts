/**
 * 負荷試験用の API サーバーの起動（koutei_perf に接続。既定のポート 3200）。
 *
 *   pnpm perf:serve                 ポート 3200（PERF_API_PORT で変更。3000・3100・5173・5273 は拒否）
 *
 * 開発用（3000）・E2E（3100）とは別のポートと別の DB を使う。`apps/api/.env` は読ませない（環境変数で渡す）。
 * 負荷の計測の公平のため、ログは warn 以上だけ。DB の接続数は製品の既定（DB_POOL_MAX=10）のまま
 * （stg の Fargate の設定に合わせて変えるときは環境変数 DB_POOL_MAX を付けて起動する）。
 * Ctrl+C で止める。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { API_DIR } from '../e2e/support/env.js';
import {
  ENV_FILE,
  FORBIDDEN_PORTS,
  PERF_API_PORT,
  assertPerfDatabase,
  parseEnvFile,
  perfDatabaseUrls,
} from './support.js';

if (FORBIDDEN_PORTS.includes(PERF_API_PORT)) {
  throw new Error(`ポート ${PERF_API_PORT} は開発・E2E 用です。別のポートを使ってください`);
}
if (!existsSync(ENV_FILE)) {
  throw new Error('tests/perf/.env.perf がありません。先に `pnpm perf:seed` を実行してください');
}
const { appUrl, ownerUrl } = perfDatabaseUrls();
assertPerfDatabase(appUrl);

// 変更履歴の時刻のトリガー（SEC-040 の統制）が有効か。perf:seed が途中で止まって無効のまま残っていたら起動しない（SECT-001）
const requireFromApi = createRequire(resolve(API_DIR, 'package.json'));
const { Client } = requireFromApi('pg') as {
  Client: new (c: { connectionString: string }) => {
    connect(): Promise<void>;
    query(t: string): Promise<{ rows: { tgenabled: string }[] }>;
    end(): Promise<void>;
  };
};
const check = new Client({ connectionString: ownerUrl });
await check.connect();
try {
  const r = await check.query(
    `SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_change_histories_occurred_at'`,
  );
  if (r.rows[0]?.tgenabled !== 'O') {
    throw new Error(
      'trg_change_histories_occurred_at が有効ではありません（perf:seed が途中で止まった可能性）。`pnpm perf:seed` をやり直してください',
    );
  }
} finally {
  await check.end();
}

const env: Record<string, string | undefined> = {
  ...process.env,
  ...parseEnvFile(ENV_FILE),
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  PORT: String(PERF_API_PORT),
  LOG_LEVEL: 'warn',
  DATABASE_URL: appUrl,
  BUILD_ID: 'perf',
  TRUST_PROXY_HOPS: '1', // 仮想利用者ごとの X-Forwarded-For を使う（接続元 IP ごとの回数制限を、実際の利用者に近づける）
};
// 開発用の接続先を持ち込まない
delete env['MIGRATION_DATABASE_URL'];

process.stdout.write(
  `負荷試験用 API を起動します：http://127.0.0.1:${PERF_API_PORT}（DB koutei_perf）\n`,
);
const child = spawn(process.execPath, ['--import', 'tsx', resolve(API_DIR, 'src', 'server.ts')], {
  cwd: API_DIR,
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => process.exit(code ?? 0));
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child.kill(sig));
