/**
 * 保持期間の定期削除（DES-067。データ編 2.11「定期処理」、基本設計 12.3）。
 *
 * ECS の一時タスク `purge`（EventBridge Scheduler が日本時間 毎日 02:00（全対象）と毎時 :05（--hourly）に起動。ADR-010）が実行する。
 * アプリの本体（2タスク）の中では動かさない。接続は app_user（業務の表は DELETE が必要な表にだけ付与済み。履歴・監査ログは
 * 削除関数 purge_expired_*() の EXECUTE だけを使う）。
 *
 * 重複起動（スケジューラの二重起動・手動実行との重なり）は、セッション単位の advisory lock（JOB_LOCK_KEY）で止める。
 * ロックは専用の接続で持つ。アプリの接続は 10 秒の無通信で切られる設定（idle_in_transaction_session_timeout）なので、
 * 長い処理の間トランザクションを開いたままにしない。
 *
 * 結果（件数・所要時間）は構造化ログに出す。失敗は ok: false の行と終了コードで知らせる（警報は CloudWatch。ADR-007）。
 */
import pg from 'pg';
import { JOB_LOCK_KEY, SESSION_LIMITS } from '@app/shared';
import type { Logger } from 'pino';
import type { PrismaClient } from '../db/client.js';

/** 削除の対象のまとまり。時刻の違う実行（毎日 02:00・毎時 :05）で、必要なものだけを選べる。 */
export const PURGE_TARGETS = [
  'change_histories',
  'audit_logs',
  'notices',
  'sessions',
  'login_throttles',
  'csv_imports',
] as const;
export type PurgeTarget = (typeof PURGE_TARGETS)[number];

/** 毎時の実行の対象（セッション・取り込みの蓄積を抑える。データ編 2.11）。 */
export const HOURLY_TARGETS: readonly PurgeTarget[] = ['sessions', 'csv_imports'];

export const PURGE_USAGE = `使い方：jobs purge [--hourly | --targets ${PURGE_TARGETS.join(',')}]`;

/**
 * コマンドの引数から、削除の対象を決める。
 * 知らない引数・同時指定は拒否する（スケジュールの設定の誤りで「毎時に全対象の削除」が黙って動くのを防ぐ。RV7-003）。
 */
export function parseTargets(args: readonly string[]): readonly PurgeTarget[] {
  let hourly = false;
  let targets: PurgeTarget[] | null = null;
  const known = new Set<string>(PURGE_TARGETS);
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--hourly') {
      if (hourly) throw new Error('--hourly が重複しています');
      hourly = true;
    } else if (a === '--targets') {
      if (targets !== null) throw new Error('--targets が重複しています');
      const names = (args[i + 1] ?? '').split(',').filter((s) => s !== '');
      const unknown = names.filter((n) => !known.has(n));
      if (names.length === 0 || unknown.length > 0) {
        throw new Error(
          `--targets は次のいずれかをカンマで区切って指定してください：${PURGE_TARGETS.join('、')}`,
        );
      }
      const dup = names.find((n, k) => names.indexOf(n) !== k);
      if (dup !== undefined) throw new Error(`--targets に同じ対象が重複しています：${dup}`);
      targets = names as PurgeTarget[];
      i += 1;
    } else {
      throw new Error(`知らない引数です：${a}`);
    }
  }
  if (hourly && targets !== null) throw new Error('--hourly と --targets は同時に指定できません');
  if (hourly) return HOURLY_TARGETS;
  return targets ?? PURGE_TARGETS;
}

/** 1回の削除関数の呼び出しの行数（データ編 2.11：1回1万行）。 */
const BATCH_SIZE = 10_000;
/** 1つの対象で繰り返す回数の上限（暴走・無限ループの防止。1万行 × 1,000回 ＝ 1,000万行）。 */
const MAX_BATCHES = 1_000;

export interface PurgeStep {
  target: PurgeTarget;
  deleted: number;
  durationMs: number;
}

export type PurgeOutcome =
  { status: 'skipped'; reason: 'locked' } | { status: 'done'; steps: PurgeStep[] };

type Db = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;
type PurgeLogger = Pick<Logger, 'info' | 'warn' | 'error'>;

/** 関数が 0 件を返すまで繰り返す（履歴・監査ログ）。 */
async function purgeByFunction(
  db: Db,
  fn: 'purge_expired_change_histories' | 'purge_expired_audit_logs',
  logger: PurgeLogger,
): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    // 関数名は上の2つの固定値だけ（利用者の入力ではない）。値は引数として渡す。
    const rows =
      fn === 'purge_expired_change_histories'
        ? await db.$queryRaw<
            { n: number }[]
          >`SELECT purge_expired_change_histories(${BATCH_SIZE}::int) AS n`
        : await db.$queryRaw<
            { n: number }[]
          >`SELECT purge_expired_audit_logs(${BATCH_SIZE}::int) AS n`;
    const n = Number(rows[0]?.n ?? 0);
    total += n;
    if (n < BATCH_SIZE) break;
    // 上限に達した（まだ残りがありうる）ことを残す。次の実行が続きを処理する（RV7-013 (b)）。
    if (i === MAX_BATCHES - 1) {
      logger.warn({ job: 'purge', target: fn, total, truncated: true }, 'purge hit batch limit');
    }
  }
  return total;
}

const PURGERS: Record<PurgeTarget, (db: Db, logger: PurgeLogger) => Promise<number>> = {
  change_histories: (db, lg) => purgeByFunction(db, 'purge_expired_change_histories', lg),
  audit_logs: (db, lg) => purgeByFunction(db, 'purge_expired_audit_logs', lg),
  // 表示の終了から 1 年（データ編 2.11）。
  notices: (db) =>
    db.$executeRaw`DELETE FROM notices WHERE display_until < now() - interval '1 year'`,
  // 絶対期限を過ぎたもの、または最後の操作から 60 分（アイドルの上限）を過ぎたもの。
  sessions: (db) =>
    db.$executeRaw`DELETE FROM sessions
      WHERE absolute_expires_at < now()
         OR last_activity_at < now() - make_interval(secs => ${SESSION_LIMITS.idleTimeoutSeconds})`,
  // 最後の更新から 24 時間。ロック中の行は残す（ロックを消して締め出しを解いてしまわないため）。
  login_throttles: (db) =>
    db.$executeRaw`DELETE FROM login_throttles
      WHERE updated_at < now() - interval '24 hours'
        AND (locked_until IS NULL OR locked_until < now())`,
  // 状態によらず期限（検査の時刻＋24時間）で消す。確定済み・破棄済みも（SEC-101 ①）。csv_import_rows は CASCADE。
  csv_imports: (db) => db.$executeRaw`DELETE FROM csv_imports WHERE expires_at < now()`,
};

/** 削除を、重複起動を防ぐロックの中で実行する。 */
export async function runPurge(deps: {
  prisma: Db;
  /** ロックを持つ専用の接続。 */
  lock: JobLock;
  logger: PurgeLogger;
  targets?: readonly PurgeTarget[];
}): Promise<PurgeOutcome> {
  const targets = deps.targets ?? PURGE_TARGETS;
  const steps: PurgeStep[] = [];
  // 取得に失敗した・skipped のときも、接続を残さないよう常に解放する（RV7-004 (a)(b)）。
  try {
    if (!(await deps.lock.tryAcquire())) {
      deps.logger.info({ job: 'purge', status: 'skipped', reason: 'locked' }, 'purge skipped');
      return { status: 'skipped', reason: 'locked' };
    }
    for (const target of targets) {
      const started = Date.now();
      try {
        const deleted = Number(await PURGERS[target](deps.prisma, deps.logger));
        const step = { target, deleted, durationMs: Date.now() - started };
        steps.push(step);
        deps.logger.info({ job: 'purge', ...step }, 'purge step done');
      } catch (err) {
        // 失敗した対象で止める（後続の対象は次の実行で処理される）。
        deps.logger.error({ job: 'purge', target, ok: false, err }, 'purge step failed');
        throw err;
      }
    }
    deps.logger.info(
      {
        job: 'purge',
        ok: true,
        deleted: Object.fromEntries(steps.map((s) => [s.target, s.deleted])),
      },
      'purge finished',
    );
    return { status: 'done', steps };
  } finally {
    await deps.lock.release();
  }
}

export interface JobLock {
  tryAcquire(): Promise<boolean>;
  release(): Promise<void>;
}

/** セッション単位の advisory lock を、専用の接続で持つ。release で接続ごと閉じる（ロックも解ける）。 */
export function createJobLock(databaseUrl: string, key: number = JOB_LOCK_KEY): JobLock {
  const client = new pg.Client({ connectionString: databaseUrl });
  // 接続が切れたときに、受け手がなくプロセスが落ちるのを防ぐ。切断は次の問い合わせの失敗として扱う（値は出さない）。
  client.on('error', () => undefined);
  let started = false;
  let closed = false;
  return {
    async tryAcquire() {
      started = true;
      await client.connect();
      const r = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1) AS locked',
        [key],
      );
      return r.rows[0]?.locked === true;
    },
    async release() {
      if (!started || closed) return;
      closed = true;
      await client.end().catch(() => undefined);
    },
  };
}
