import { defineConfig } from 'prisma/config';

// マイグレーションと生成は、DDL の権限を持つ専用ロール（app_owner）の接続で行う（DES-048・049）。
// 実行時のアプリ（app_user）の接続は DATABASE_URL で、ここでは使わない。
// 値は apps/api/.env（scripts/db-setup-dev.ps1 が作る。git 管理外）から読む。
// `prisma validate` と `prisma generate` は DB に接続しないため、未設定でも動くよう既定値を置く。
try {
  process.loadEnvFile('.env');
} catch {
  // .env が無い環境（CI など）では、環境変数をそのまま使う。
}

const migrationUrl =
  process.env['MIGRATION_DATABASE_URL'] ?? 'postgresql://invalid:invalid@localhost:5432/invalid';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed/dev.ts',
  },
  datasource: {
    url: migrationUrl,
    ...(process.env['SHADOW_DATABASE_URL']
      ? { shadowDatabaseUrl: process.env['SHADOW_DATABASE_URL'] }
      : {}),
  },
});
