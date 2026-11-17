/**
 * 版管理する表への書き込みトランザクション（詳細設計_データ 2.7(3)、ADR-005、SEC-002）。
 *
 * 規則：
 *  - CSV の確定（kind: csv-commit）だけは、その前に pg_try_advisory_xact_lock(CSV_COMMIT_LOCK_KEY) を取り、取れなければ 409 IMPORT_IN_PROGRESS。
 *  - 最初に pg_advisory_xact_lock(WRITE_LOCK_KEY) を取り、書き込みを1つずつ順に実行する。
 *    変更番号の採番順＝確定順にして、ポーリングの取りこぼしを防ぐ。
 *  - ロックの待ち 3 秒（lock_timeout）、文の実行 5 秒（statement_timeout。CSV 確定だけ 60 秒）。
 *    ロックを取れなければ 503 SERVICE_BUSY。
 *  - アプリ内の書き込みの同時待ちは最大 5。超えたら待たずに 503 SERVICE_BUSY（読み取りの接続を使い切らない）。
 *  - 禁止：コールバックの中で外部通信・Argon2・CSV の解析・利用者の入力に比例するループを行わない
 *    （ロックを持ったまま全員の書き込みを止めないため）。それらはロックを取る前に済ませる。
 *  - 認証の内部の更新（sessions・login_throttles・users の認証用の列）はここを通さない（ロックを取らない）。
 */
import { CSV_COMMIT_LOCK_KEY, WRITE_LIMITS, WRITE_LOCK_KEY } from '@app/shared';
import { AppError } from '../http/app-error.js';
import type { Prisma, PrismaClient } from './client.js';
import { findSqlState } from './sql-state.js';

export type WriteKind = 'normal' | 'csv-commit';

export { findSqlState };

const LOCK_NOT_AVAILABLE = '55P03';
/** Prisma：interactive transaction の接続の取得待ち切れ・時間切れ（混雑。RV0-011）。 */
const PRISMA_TRANSACTION_TIMEOUT = 'P2028';

function isPrismaTransactionTimeout(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === PRISMA_TRANSACTION_TIMEOUT
  );
}

function busy(cause?: unknown): AppError {
  return new AppError('SERVICE_BUSY', {
    retryAfterSeconds: WRITE_LIMITS.retryAfterSeconds,
    cause,
  });
}

export type WriteTransaction = <T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { kind?: WriteKind },
) => Promise<T>;

export function createWriteTransaction(
  prisma: Pick<PrismaClient, '$transaction'>,
  options: { maxConcurrentWrites?: number } = {},
): WriteTransaction {
  const max = options.maxConcurrentWrites ?? WRITE_LIMITS.maxConcurrentWrites;
  // 実行中と待ちの合計。この数を超える書き込みは待たせずに断る。
  let inFlight = 0;

  return async (fn, { kind = 'normal' } = {}) => {
    if (inFlight >= max) throw busy();
    inFlight += 1;
    const statementMs =
      kind === 'csv-commit'
        ? WRITE_LIMITS.csvCommitStatementTimeoutMs
        : WRITE_LIMITS.statementTimeoutMs;
    const totalMs =
      kind === 'csv-commit'
        ? WRITE_LIMITS.csvCommitTransactionTimeoutMs
        : WRITE_LIMITS.transactionTimeoutMs;
    try {
      return await prisma.$transaction(
        async (tx) => {
          // SET LOCAL はトランザクションの終わりで元に戻る。set_config(…, true) と同じで、値を束縛できる。
          await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${WRITE_LIMITS.lockTimeoutMs}ms`}, true)`;
          await tx.$executeRaw`SELECT set_config('statement_timeout', ${`${statementMs}ms`}, true)`;
          if (kind === 'csv-commit') {
            // CSV の確定は全体で 1 本（ECS のタスクをまたぐ。RV5-004）。書き込みのロックを待つ前に、取れなければ待たずに断る。
            const [lock] = await tx.$queryRaw<
              { locked: boolean }[]
            >`SELECT pg_try_advisory_xact_lock(${CSV_COMMIT_LOCK_KEY}) AS locked`;
            if (lock?.locked !== true) throw new AppError('IMPORT_IN_PROGRESS');
          }
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${WRITE_LOCK_KEY})`;
          return fn(tx);
        },
        // maxWait は接続の取得待ち。アプリ側の上限（totalMs）はロック待ちを含めて設ける。
        { timeout: totalMs + WRITE_LIMITS.lockTimeoutMs, maxWait: WRITE_LIMITS.lockTimeoutMs },
      );
    } catch (err) {
      const state = findSqlState(err);
      // lock_timeout の超過は 55P03、接続の取得待ち切れ・トランザクションの時間切れは P2028：どちらも混雑として
      // 503 にする。文の実行が長すぎる（57014。statement_timeout）場合は想定外として、そのまま上に投げる（500）。
      if (state === LOCK_NOT_AVAILABLE || isPrismaTransactionTimeout(err)) throw busy(err);
      throw err;
    } finally {
      inFlight -= 1;
    }
  };
}
