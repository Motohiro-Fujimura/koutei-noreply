/**
 * パスワードのハッシュ（Argon2id。データ編 2.12(8)）。
 *  - 入力は NFKC 正規化してからハッシュ・照合する。
 *  - 同時実行数と待ち行列に上限を設ける（SEC-003）。
 *  - 存在しない ID・無効な利用者・ロック中でも同じ量の計算をするためのダミーのハッシュを持つ（SEC-015）。
 */
import { randomBytes } from 'node:crypto';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import { ARGON2_OPTIONS, type Argon2Params } from './argon2-params.js';
import { createConcurrencyLimiter, type ConcurrencyLimiter } from './concurrency-limiter.js';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** ハッシュが壊れている・形式違いのときは false（例外にしない）。 */
  verify(passwordHash: string, password: string): Promise<boolean>;
  /** 現在のパラメータと違う（引き上げた）ハッシュか。ログイン成功時に更新する（データ編 2.12(8)）。 */
  needsRehash(passwordHash: string): boolean;
  /** 現在のパラメータで作ったダミーのハッシュ（起動時に1度だけ作る）。 */
  dummyHash(): Promise<string>;
}

export function normalizePassword(password: string): string {
  return password.normalize('NFKC');
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/;

export function createPasswordHasher(
  options: {
    params?: Argon2Params;
    limiter?: ConcurrencyLimiter;
  } = {},
): PasswordHasher {
  const params = options.params ?? ARGON2_OPTIONS;
  const limiter = options.limiter ?? createConcurrencyLimiter({ maxConcurrent: 4, maxQueue: 64 });
  let dummy: Promise<string> | undefined;

  const hasher: PasswordHasher = {
    hash: (password) => limiter.run(() => argon2Hash(normalizePassword(password), params)),

    verify: (passwordHash, password) =>
      limiter.run(async () => {
        try {
          return await argon2Verify(passwordHash, normalizePassword(password));
        } catch {
          // 匿名化済みの無効値など、ハッシュとして読めないもの。
          return false;
        }
      }),

    needsRehash(passwordHash) {
      const m = PHC.exec(passwordHash);
      if (!m) return true;
      return (
        Number(m[1]) !== params.memoryCost ||
        Number(m[2]) !== params.timeCost ||
        Number(m[3]) !== params.parallelism
      );
    },

    dummyHash() {
      // 乱数の入力でよい。照合は必ず失敗するので、値の中身に意味はない。
      dummy ??= limiter
        .run(() => argon2Hash(randomBytes(24).toString('base64'), params))
        .catch((err: unknown) => {
          // 混雑で作れなかったときに、失敗を覚えたままにしない。
          dummy = undefined;
          throw err;
        });
      return dummy;
    },
  };
  return hasher;
}
