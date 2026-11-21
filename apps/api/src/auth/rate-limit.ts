/**
 * 接続元ごとの試行回数の制限（API 2.1、ADR-003、SEC-003・SEC-004・SEC-005）。
 * 台数ごとのメモリ上の固定窓でよい（正確さより攻撃の遅延が目的。security-auditor が了承）。
 * 固定窓なので、窓の境目をまたぐと最大で上限の約 2 倍が通る。キーが MAX_KEYS を超えると全部捨てる（メモリの上限）ため、
 * 用途ごと（接続元・CSV 出力など）に別のインスタンスを使い、互いの数え方に影響させない。
 */
import { AppError } from '../http/app-error.js';

export const RATE_LIMITS = {
  /** ログイン系（/auth/login・/auth/mfa/*・/auth/password・/auth/reauth）：1分あたり。 */
  authPerMinute: 20,
  /** その他の API：1分あたり。 */
  generalPerMinute: 600,
  /** ロック中の ID への試行（SEC-005）：接続元ごとに、さらに絞る。 */
  lockedAttemptsPerMinute: 3,
  windowMs: 60_000,
} as const;

/** メモリの上限（接続元の数）。超えたら古い窓を捨て、それでも多ければ全部捨てる。 */
const MAX_KEYS = 50_000;

export interface RateLimiter {
  /** 1回数える。上限を超えたら 429 RATE_LIMITED（Retry-After 付き）を投げる。 */
  hit(key: string, limit: number): void;
}

export function createRateLimiter(now: () => number = Date.now): RateLimiter {
  const windows = new Map<string, { start: number; count: number }>();

  function sweep(t: number): void {
    for (const [k, w] of windows) if (t - w.start >= RATE_LIMITS.windowMs) windows.delete(k);
    if (windows.size > MAX_KEYS) windows.clear();
  }

  return {
    hit(key, limit) {
      const t = now();
      if (windows.size >= MAX_KEYS) sweep(t);
      let w = windows.get(key);
      if (w === undefined || t - w.start >= RATE_LIMITS.windowMs) {
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      if (w.count > limit) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((w.start + RATE_LIMITS.windowMs - t) / 1000),
        );
        throw new AppError('RATE_LIMITED', { retryAfterSeconds });
      }
    },
  };
}

const AUTH_PATHS = ['/api/v1/auth/login', '/api/v1/auth/password', '/api/v1/auth/reauth'];

/** ログイン系の API か（1分あたり20回の対象）。 */
export function isAuthPath(path: string): boolean {
  return AUTH_PATHS.includes(path) || path.startsWith('/api/v1/auth/mfa/');
}

/** 第二要素・再認証の API（/auth/mfa/*・/auth/reauth）の利用者ごとの制限（SEC-053④）。 */
export const SENSITIVE_LIMITS = {
  /** 1分あたり。誤りは5回でロックされるため、正しい利用では足りる。 */
  perMinute: 5,
  /** 同時に処理する件数（1つの利用者につき）。 */
  concurrent: 1,
} as const;

export interface SensitiveGate {
  /**
   * 利用者の要求を1件受け付ける。同時に処理中の要求がある・1分の上限を超えたときは 429 RATE_LIMITED。
   * 返す関数で終了を知らせる（成功・失敗・例外のどれでも必ず呼ぶ）。
   * 接続元に頼らない制限：複数の接続元・複数のセッションから同時に送っても、利用者ごとに数える。
   */
  enter(userId: string): () => void;
}

export function createSensitiveGate(
  options: { perMinute?: number; now?: () => number } = {},
): SensitiveGate {
  const limiter = createRateLimiter(options.now);
  const perMinute = options.perMinute ?? SENSITIVE_LIMITS.perMinute;
  const inFlight = new Set<string>();
  return {
    enter(userId) {
      if (inFlight.has(userId)) throw new AppError('RATE_LIMITED', { retryAfterSeconds: 1 });
      limiter.hit(`sensitive:${userId}`, perMinute);
      inFlight.add(userId);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        inFlight.delete(userId);
      };
    },
  };
}
