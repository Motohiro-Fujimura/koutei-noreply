/**
 * 同時実行の上限と待ち行列の上限（SEC-003）。Argon2（64 MiB）のように重い処理を、
 * 多数の接続元からのログインで使い切られないようにする。待ち行列も一杯なら、待たせずに断る。
 */
import { AppError } from '../http/app-error.js';

export interface ConcurrencyLimiter {
  run<T>(task: () => Promise<T>): Promise<T>;
  /** 試験・監視用。 */
  stats(): { running: number; waiting: number };
}

export function createConcurrencyLimiter(options: {
  maxConcurrent: number;
  maxQueue: number;
}): ConcurrencyLimiter {
  let running = 0;
  const waiting: (() => void)[] = [];

  // 枠は直接受け渡す（RV1-008）。待ちがあるときは running を減らさず、待ちの先頭がその枠を引き継ぐ。
  // 減らしてから起こすと、起きた側が running を数え直すまでの間に新しい run() が空きを見て入り、上限を超える。
  const release = (): void => {
    const next = waiting.shift();
    if (next === undefined) running -= 1;
    else next();
  };

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (running >= options.maxConcurrent) {
        if (waiting.length >= options.maxQueue) {
          throw new AppError('SERVICE_BUSY', { retryAfterSeconds: 2 });
        }
        // 起こされたときは、すでに枠が自分に渡されている（running は数え済み）。
        await new Promise<void>((resolve) => waiting.push(resolve));
      } else {
        running += 1;
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
    stats: () => ({ running, waiting: waiting.length }),
  };
}
