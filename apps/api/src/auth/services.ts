/**
 * 認証・ユーザー管理の API が使う部品をまとめた依存（アプリで1つだけ作って渡す。RV0-026）。
 * 書き込みの同時数の上限（createWriteTransaction）が要求ごとに別々に数えられないよう、ここで1つ作る。
 */
import type { FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { EXPORT_LIMITS } from '@app/shared';
import type { Config } from '../config.js';
import type { PrismaClient } from '../db/client.js';
import { createWriteTransaction, type WriteTransaction } from '../db/write-transaction.js';
import { loadCommonPasswords } from './common-passwords.js';
import { createPasswordHasher, type PasswordHasher } from './password-hasher.js';
import { createPasswordPolicy, type PasswordPolicy } from './password-policy.js';
import { createPwnedChecker } from './pwned.js';
import {
  createRateLimiter,
  createSensitiveGate,
  type RateLimiter,
  type SensitiveGate,
} from './rate-limit.js';

/**
 * 本番で Pwned Passwords の照会が無効のとき、この件数未満の一覧（＝組み込みのものだけ）なら警告する。
 * 組み込み一覧＋Pwned 照会を基準とする（SEC-054 / RV7-019、発注者の決定 2026-11-21）ので、照会が有効なら警告しない。
 */
export const COMMON_PASSWORDS_MIN_WITHOUT_PWNED = 10_000;

export interface ExportLimits {
  perMinute: number;
  /** タスクごとの全利用者の同時の出力数。 */
  maxConcurrent: number;
  dailyCountAlarm: number;
  dailyRowsAlarm: number;
}

export interface AuthServices {
  config: Config;
  logger: Logger;
  prisma: PrismaClient;
  writeTx: WriteTransaction;
  hasher: PasswordHasher;
  passwordPolicy: PasswordPolicy;
  rateLimiter: RateLimiter;
  /** CSV 出力（#58）の1分あたりの回数。ほかの回数制限と別の窓（RV7-011）。試験で差し替える。 */
  exportRateLimiter: RateLimiter;
  /** /auth/mfa/*・/auth/reauth の利用者ごとの制限（同時1件・1分5件。SEC-053④）。 */
  sensitiveGate: SensitiveGate;
  /** CSV 出力（#58）の回数の制限としきい値（SEC-098 ③）。試験で差し替える。 */
  exportLimits: ExportLimits;
  /** 現在時刻。試験で差し替える。 */
  now: () => Date;
  /** #8 GET /notices/active の結果をタスクのメモリに持つ時間（ミリ秒。0 で無効。SEC-070）。 */
  activeNoticeCacheMs: number;
}

/** #8 の結果の保持時間の既定（10秒。お知らせを書き込んだタスクでは即座に捨てる）。 */
export const ACTIVE_NOTICE_CACHE_MS = 10_000;

/** 起動時の一覧の状態のログ。照会が無効で一覧も小さいときだけ、実際の抜けとして警告する。 */
export function logCommonPasswordsStatus(
  logger: Pick<Logger, 'warn' | 'info'>,
  entries: number,
  pwnedEnabled: boolean,
): void {
  if (!pwnedEnabled && entries < COMMON_PASSWORDS_MIN_WITHOUT_PWNED) {
    logger.warn(
      { entries, minimum: COMMON_PASSWORDS_MIN_WITHOUT_PWNED },
      'Pwned Passwords lookup is disabled and the common-password list is small; enable PWNED_PASSWORDS_ENABLED or set COMMON_PASSWORDS_FILE (NFR-008, SEC-054)',
    );
    return;
  }
  logger.info({ entries, pwnedEnabled }, 'common-password list loaded');
}

export function createAuthServices(
  deps: Pick<AuthServices, 'config' | 'logger' | 'prisma'> & Partial<AuthServices>,
): AuthServices {
  const { config, logger, prisma } = deps;
  const commonPasswords =
    deps.passwordPolicy === undefined ? loadCommonPasswords(config.auth.commonPasswordsFile) : null;
  if (commonPasswords !== null && config.nodeEnv === 'production') {
    logCommonPasswordsStatus(logger, commonPasswords.size, config.auth.pwnedPasswordsEnabled);
  }
  return {
    config,
    logger,
    prisma,
    writeTx: deps.writeTx ?? createWriteTransaction(prisma),
    hasher: deps.hasher ?? createPasswordHasher(),
    passwordPolicy:
      deps.passwordPolicy ??
      createPasswordPolicy({
        commonPasswords: commonPasswords ?? new Set<string>(),
        pwned: createPwnedChecker({
          enabled: config.auth.pwnedPasswordsEnabled,
          baseUrl: config.auth.pwnedPasswordsUrl,
          logger,
        }),
      }),
    rateLimiter: deps.rateLimiter ?? createRateLimiter(),
    exportRateLimiter: deps.exportRateLimiter ?? createRateLimiter(),
    sensitiveGate: deps.sensitiveGate ?? createSensitiveGate(),
    exportLimits: deps.exportLimits ?? EXPORT_LIMITS,
    now: deps.now ?? (() => new Date()),
    activeNoticeCacheMs: deps.activeNoticeCacheMs ?? ACTIVE_NOTICE_CACHE_MS,
  };
}

// ---- 応答の後の処理 ----

type AfterTask = () => Promise<void>;
const afterTasks = new WeakMap<FastifyRequest, AfterTask[]>();

/**
 * 応答を返した後に行う処理を登録する。再ハッシュの DB 更新など、応答時間に差を出したくない処理に使う
 * （SEC-015）。失敗しても応答には影響させず、警告ログだけ残す。
 */
export function runAfterResponse(req: FastifyRequest, task: AfterTask): void {
  const list = afterTasks.get(req) ?? [];
  list.push(task);
  afterTasks.set(req, list);
}

export async function flushAfterResponse(req: FastifyRequest, logger: Logger): Promise<void> {
  const list = afterTasks.get(req);
  if (list === undefined) return;
  afterTasks.delete(req);
  for (const task of list) {
    try {
      await task();
    } catch (err) {
      logger.warn({ err, requestId: req.id }, 'after-response task failed');
    }
  }
}
