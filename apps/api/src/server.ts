import { buildApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { checkDatabase, createPrismaClient } from './db/client.js';
import { createAuthServices } from './auth/services.js';
import { createLogger } from './logger.js';
import { warnIfCspReportOnlyInProduction } from './http/security-headers.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    // ロガーの設定を読めないため、標準エラーに出して終了する。値は含まれない（ConfigError）。
    const message = err instanceof ConfigError ? err.message : '設定を読み込めませんでした';
    process.stderr.write(`${message}\n`);
    process.exit(1);
  }

  const logger = createLogger(config);
  // 本番で CSP が報告だけのままなら、戻し忘れに気づけるよう警告と警報の元を出す（RV7-012）。
  warnIfCspReportOnlyInProduction(config, logger);
  const prisma = createPrismaClient({ databaseUrl: config.databaseUrl, poolMax: config.dbPoolMax });
  const services = createAuthServices({ config, logger, prisma });
  // ダミーのハッシュは起動時に作る（存在しない ID のログインでも同じ計算量にするため。SEC-015）。
  await services.hasher.dummyHash();
  const app = buildApp({ config, logger, checkDb: () => checkDatabase(prisma), services });

  // ECS の停止（SIGTERM）で、処理中の要求を終えてから落とす。
  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'shutting down');
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.host, port: config.port });
}

main().catch((err: unknown) => {
  process.stderr.write(`起動に失敗しました：${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
