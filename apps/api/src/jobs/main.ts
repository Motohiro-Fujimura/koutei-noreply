/**
 * 定期処理の入口（ECS の一時タスク `purge`。ADR-010）。
 *   node dist/jobs.js purge              全部（毎日 02:00 の実行）
 *   node dist/jobs.js purge --hourly     セッションと取り込みの一時データだけ（毎時 :05 の実行）
 *   node dist/jobs.js purge --targets sessions,csv_imports
 *
 * このタスクは app_user の接続文字列だけを受け取る（HMAC 鍵・TOTP の鍵などは注入されない。ADR-010）。
 * そのため、アプリ本体の loadConfig() は使わず、必要な環境変数（DATABASE_URL・LOG_LEVEL）だけを読む。
 *
 * 終了コード：0 成功（ロック中で skipped の場合を含む）、1 実行の失敗、2 使い方・設定の誤り。
 */
import { createPrismaClient } from '../db/client.js';
import { createLogger } from '../logger.js';
import { createJobLock, parseTargets, PURGE_USAGE, runPurge } from './purge.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
type LogLevel = (typeof LOG_LEVELS)[number];

async function main(): Promise<number> {
  const [command, ...args] = process.argv.slice(2);
  if (command !== 'purge') {
    process.stderr.write(`${PURGE_USAGE}\n`);
    return 2;
  }
  // 引数の誤りは接続の前に検査し、案内を stderr に出す。設定の誤りが「全対象の削除」として
  // 黙って動かないようにするため（RV7-003）。
  let targets;
  try {
    targets = parseTargets(args);
  } catch (err) {
    const message = err instanceof Error ? err.message : '引数が不正です';
    process.stderr.write(`${message}\n${PURGE_USAGE}\n`);
    return 2;
  }
  const databaseUrl = process.env['DATABASE_URL'] ?? '';
  if (!/^postgres(ql)?:\/\//.test(databaseUrl)) {
    process.stderr.write('DATABASE_URL（postgresql:// で始まる接続文字列）が必要です\n');
    return 2;
  }
  const level = process.env['LOG_LEVEL'] ?? 'info';
  const logger = createLogger({
    logLevel: (LOG_LEVELS as readonly string[]).includes(level) ? (level as LogLevel) : 'info',
  });
  const prisma = createPrismaClient({ databaseUrl, poolMax: 1 });
  try {
    await runPurge({ prisma, lock: createJobLock(databaseUrl), logger, targets });
    return 0;
  } catch (err) {
    // 値（接続文字列など）は出さない。詳細は runPurge が構造化ログに出している。
    process.stderr.write(`定期処理に失敗しました：${err instanceof Error ? err.name : 'error'}\n`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main().then((code) => process.exit(code));
