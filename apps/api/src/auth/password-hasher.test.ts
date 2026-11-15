import { describe, expect, it } from 'vitest';
import { ARGON2_OPTIONS, type Argon2Params } from './argon2-params.js';
import { createConcurrencyLimiter } from './concurrency-limiter.js';
import { createPasswordHasher } from './password-hasher.js';
import { AppError } from '../http/app-error.js';

// 試験を速くするための軽いパラメータ。本番のパラメータの検査は最後の1件だけ。
const LIGHT: Argon2Params = { ...ARGON2_OPTIONS, memoryCost: 256, timeCost: 1 };

describe('パスワードのハッシュ', () => {
  const hasher = createPasswordHasher({ params: LIGHT });

  it('Argon2id の PHC 文字列で、同じ入力でも毎回違う（塩）。照合できる', async () => {
    const a = await hasher.hash('Correct-Horse-1234');
    const b = await hasher.hash('Correct-Horse-1234');
    expect(a).toMatch(/^\$argon2id\$v=19\$m=256,t=1,p=1\$/);
    expect(a).not.toBe(b);
    expect(await hasher.verify(a, 'Correct-Horse-1234')).toBe(true);
    expect(await hasher.verify(a, 'Correct-Horse-1235')).toBe(false);
  });

  it('NFKC 正規化してから処理する（全角と半角の英数字は同じパスワード）', async () => {
    const h = await hasher.hash('ＡＢＣＤＥＦ１２３４５６７');
    expect(await hasher.verify(h, 'ABCDEF1234567')).toBe(true);
  });

  it('ハッシュとして読めない値（匿名化済みの無効値・空）は例外にせず false', async () => {
    expect(await hasher.verify('!anonymized', 'x')).toBe(false);
    expect(await hasher.verify('', 'x')).toBe(false);
  });

  it('needsRehash：パラメータが違う・形式違いは true、同じなら false', async () => {
    const h = await hasher.hash('Correct-Horse-1234');
    expect(hasher.needsRehash(h)).toBe(false);
    const stronger = createPasswordHasher({ params: { ...LIGHT, timeCost: 2 } });
    expect(stronger.needsRehash(h)).toBe(true);
    expect(hasher.needsRehash('$argon2i$v=19$m=256,t=1,p=1$abc$def')).toBe(true);
    expect(hasher.needsRehash('!anonymized')).toBe(true);
  });

  it('ダミーのハッシュは1度だけ作り、現在のパラメータで、どの入力にも一致しない', async () => {
    const d1 = await hasher.dummyHash();
    expect(await hasher.dummyHash()).toBe(d1);
    expect(d1).toMatch(/^\$argon2id\$v=19\$m=256,t=1,p=1\$/);
    expect(await hasher.verify(d1, 'anything-1234567')).toBe(false);
  });

  it('混雑でダミーを作れなかったときは、失敗を覚えず次に作り直す', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 0 });
    const h = createPasswordHasher({ params: LIGHT, limiter });
    const busy = limiter.run(() => new Promise<void>((r) => setTimeout(r, 50)));
    await expect(h.dummyHash()).rejects.toBeInstanceOf(AppError);
    await busy;
    await expect(h.dummyHash()).resolves.toMatch(/^\$argon2id\$/);
  });

  it('本番のパラメータ（64 MiB・反復 3・並列 1）で作る', async () => {
    const real = createPasswordHasher();
    const h = await real.hash('Correct-Horse-1234');
    expect(h.startsWith('$argon2id$v=19$m=65536,t=3,p=1$')).toBe(true);
    expect(real.needsRehash(h)).toBe(false);
  }, 60_000);
});

describe('同時実行の上限（SEC-003）', () => {
  it('上限を超える分は待ち、待ち行列も一杯なら待たせずに 503 SERVICE_BUSY', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 2, maxQueue: 1 });
    const release: (() => void)[] = [];
    const task = () => new Promise<void>((resolve) => release.push(resolve));
    const p1 = limiter.run(task);
    const p2 = limiter.run(task);
    const p3 = limiter.run(task); // 待ち
    await Promise.resolve();
    expect(limiter.stats()).toEqual({ running: 2, waiting: 1 });
    await expect(limiter.run(task)).rejects.toMatchObject({
      code: 'SERVICE_BUSY',
      retryAfterSeconds: 2,
    });
    release.shift()?.();
    await p1;
    await new Promise((r) => setTimeout(r, 0));
    expect(limiter.stats()).toEqual({ running: 2, waiting: 0 });
    release.splice(0).forEach((r) => r());
    await Promise.all([p2, p3]);
    expect(limiter.stats()).toEqual({ running: 0, waiting: 0 });
  });

  it('処理が失敗しても枠を返す', async () => {
    const limiter = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 0 });
    await expect(limiter.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(limiter.run(() => Promise.resolve(1))).resolves.toBe(1);
  });
});
