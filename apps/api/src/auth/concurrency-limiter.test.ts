import { describe, expect, it } from 'vitest';
import { createConcurrencyLimiter } from './concurrency-limiter.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('createConcurrencyLimiter', () => {
  it('上限までは同時に動き、超えた分は待つ', async () => {
    const lim = createConcurrencyLimiter({ maxConcurrent: 2, maxQueue: 5 });
    const gates = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const runs = gates.map((g, i) =>
      lim.run(async () => {
        started.push(i);
        await g.promise;
      }),
    );
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    expect(lim.stats()).toEqual({ running: 2, waiting: 1 });
    gates[0]?.resolve();
    await runs[0];
    await Promise.resolve();
    expect(started).toEqual([0, 1, 2]);
    gates[1]?.resolve();
    gates[2]?.resolve();
    await Promise.all(runs);
    expect(lim.stats()).toEqual({ running: 0, waiting: 0 });
  });

  it('待ち行列が一杯なら待たせずに SERVICE_BUSY で断る', async () => {
    const lim = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 1 });
    const g = deferred();
    const a = lim.run(() => g.promise);
    const b = lim.run(() => g.promise);
    await expect(lim.run(() => Promise.resolve())).rejects.toMatchObject({ code: 'SERVICE_BUSY' });
    g.resolve();
    await Promise.all([a, b]);
  });

  it('解放と同じ瞬間に新しい呼び出しが来ても、実行中の数が上限を超えない（RV1-008）', async () => {
    const lim = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 5 });
    let active = 0;
    let maxActive = 0;
    const enter = () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
    };
    let late: Promise<void> | undefined;
    const gateB = deferred();
    // async のままにして、マイクロタスクの順序（本物の呼び出しと同じ）を保つ。
    /* eslint-disable @typescript-eslint/require-await */
    const a = lim.run(async () => {
      enter();
      // 解放（release）の直後で、待ちの先頭（B）が動き出す直前のマイクロタスクで新しい呼び出し C を入れる。
      // task の終了 → 解放の順に積まれるジョブの間に挟まるよう、2段のマイクロタスクで遅らせている。
      queueMicrotask(() =>
        queueMicrotask(() => {
          late = lim.run(async () => {
            enter();
            active -= 1;
          });
        }),
      );
      active -= 1;
    });
    /* eslint-enable @typescript-eslint/require-await */
    const b = lim.run(async () => {
      enter();
      await gateB.promise;
      active -= 1;
    });
    await a;
    // 枠は B に渡されており、C は横取りできずに待つ。
    expect(lim.stats()).toEqual({ running: 1, waiting: 1 });
    gateB.resolve();
    await Promise.all([b, late]);
    expect(maxActive).toBe(1);
    expect(lim.stats()).toEqual({ running: 0, waiting: 0 });
  });

  it('タスクが失敗しても枠を返す', async () => {
    const lim = createConcurrencyLimiter({ maxConcurrent: 1, maxQueue: 1 });
    await expect(lim.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(lim.stats()).toEqual({ running: 0, waiting: 0 });
    await expect(lim.run(() => Promise.resolve(1))).resolves.toBe(1);
  });
});
