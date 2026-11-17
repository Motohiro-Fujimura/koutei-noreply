import { describe, expect, it, vi } from 'vitest';
import { CSV_COMMIT_LOCK_KEY, WRITE_LIMITS, WRITE_LOCK_KEY } from '@app/shared';
import { AppError } from '../http/app-error.js';
import type { Prisma } from './client.js';
import { createWriteTransaction, findSqlState } from './write-transaction.js';

/** 実行された SQL（テンプレートの文字列部分と値）を記録する偽のトランザクション。 */
function fakePrisma(
  options: {
    failOn?: (sql: string) => Error | undefined;
    txOptions?: unknown[];
    /** pg_try_advisory_xact_lock の結果（既定は取れる）。 */
    importLockFree?: boolean;
  } = {},
) {
  const executed: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      executed.push({ sql, values });
      const err = options.failOn?.(sql);
      return err ? Promise.reject(err) : Promise.resolve(1);
    },
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      executed.push({ sql: strings.join('?'), values });
      return Promise.resolve([{ locked: options.importLockFree ?? true }]);
    },
  } as unknown as Prisma.TransactionClient;
  const prisma = {
    $transaction: vi.fn((fn: (t: Prisma.TransactionClient) => Promise<unknown>, opts: unknown) => {
      options.txOptions?.push(opts);
      return fn(tx);
    }),
  };
  return { prisma: prisma as never, executed, tx };
}

describe('withWriteTransaction（DES-044）', () => {
  it('最初に lock_timeout・statement_timeout を設定し、advisory lock を取ってから本体を実行する', async () => {
    const { prisma, executed } = fakePrisma();
    const run = createWriteTransaction(prisma);
    const order: string[] = [];
    const result = await run(() => {
      order.push(`body after ${executed.length} statements`);
      return Promise.resolve('done');
    });
    expect(result).toBe('done');
    expect(order).toEqual(['body after 3 statements']);
    expect(executed[0]?.sql).toContain("set_config('lock_timeout'");
    expect(executed[0]?.values).toEqual([`${WRITE_LIMITS.lockTimeoutMs}ms`]);
    expect(executed[1]?.sql).toContain("set_config('statement_timeout'");
    expect(executed[1]?.values).toEqual([`${WRITE_LIMITS.statementTimeoutMs}ms`]);
    expect(executed[2]?.sql).toContain('pg_advisory_xact_lock');
    expect(executed[2]?.values).toEqual([WRITE_LOCK_KEY]);
  });

  it('CSV 確定は文の上限を 60 秒、トランザクション全体を 90 秒（+ロック待ち）にする', async () => {
    const txOptions: unknown[] = [];
    const { prisma, executed } = fakePrisma({ txOptions });
    await createWriteTransaction(prisma)(() => Promise.resolve(null), { kind: 'csv-commit' });
    expect(executed[1]?.values).toEqual(['60000ms']);
    expect(txOptions[0]).toMatchObject({ timeout: 90_000 + WRITE_LIMITS.lockTimeoutMs });
  });

  it('CSV 確定だけは、書き込みのロックの前に専用のロックを待たずに取る（RV5-004）。普通の書き込みは取らない', async () => {
    const csv = fakePrisma();
    await createWriteTransaction(csv.prisma)(() => Promise.resolve(null), { kind: 'csv-commit' });
    expect(csv.executed[2]?.sql).toContain('pg_try_advisory_xact_lock');
    expect(csv.executed[2]?.values).toEqual([CSV_COMMIT_LOCK_KEY]);
    expect(csv.executed[3]?.values).toEqual([WRITE_LOCK_KEY]); // 書き込みのロックはその後
    const normal = fakePrisma();
    await createWriteTransaction(normal.prisma)(() => Promise.resolve(null));
    expect(normal.executed.some((e) => e.sql.includes('pg_try_advisory'))).toBe(false);
  });

  it('専用のロックを取れなければ、書き込みのロックを待たず本体も実行せず 409 IMPORT_IN_PROGRESS', async () => {
    const { prisma, executed } = fakePrisma({ importLockFree: false });
    const body = vi.fn(() => Promise.resolve(1));
    await expect(
      createWriteTransaction(prisma)(body, { kind: 'csv-commit' }),
    ).rejects.toMatchObject({ name: 'AppError', code: 'IMPORT_IN_PROGRESS' });
    expect(body).not.toHaveBeenCalled();
    expect(executed.some((e) => e.values.includes(WRITE_LOCK_KEY))).toBe(false);
  });

  it('ロックを取れない（SQLSTATE 55P03）ときは 503 SERVICE_BUSY（Retry-After: 2）', async () => {
    const lockError = Object.assign(new Error('could not obtain lock'), {
      code: 'P2010',
      meta: { code: '55P03', message: 'canceling statement due to lock timeout' },
    });
    const { prisma } = fakePrisma({
      failOn: (sql) => (sql.includes('advisory') ? lockError : undefined),
    });
    const run = createWriteTransaction(prisma);
    await expect(run(() => Promise.resolve(1))).rejects.toMatchObject({
      name: 'AppError',
      code: 'SERVICE_BUSY',
      retryAfterSeconds: 2,
    });
  });

  it('接続の取得待ち切れ・トランザクションの時間切れ（Prisma P2028）も 503 SERVICE_BUSY（RV0-011）', async () => {
    const { prisma } = fakePrisma();
    const run = createWriteTransaction(prisma);
    const timeout = Object.assign(new Error('Unable to start a transaction in the given time'), {
      code: 'P2028',
    });
    await expect(run(() => Promise.reject(timeout))).rejects.toMatchObject({
      code: 'SERVICE_BUSY',
      retryAfterSeconds: 2,
    });
  });

  it('statement_timeout（57014）は混雑ではなく想定外として、そのまま投げ直す', async () => {
    const { prisma } = fakePrisma();
    const run = createWriteTransaction(prisma);
    const canceled = Object.assign(new Error('canceling statement due to statement timeout'), {
      code: 'P2010',
      meta: { code: '57014' },
    });
    await expect(run(() => Promise.reject(canceled))).rejects.toBe(canceled);
  });

  it('ほかのエラーはそのまま投げ直す（握りつぶさない）', async () => {
    const { prisma } = fakePrisma();
    const run = createWriteTransaction(prisma);
    const boom = new Error('constraint violation');
    await expect(run(() => Promise.reject(boom))).rejects.toBe(boom);
  });

  it('同時の書き込みは最大 5 まで。6 つ目は待たずに SERVICE_BUSY、終わった後は再び受け付ける', async () => {
    const { prisma } = fakePrisma();
    const run = createWriteTransaction(prisma, { maxConcurrentWrites: 5 });
    const releases: (() => void)[] = [];
    const pending = Array.from({ length: 5 }, () =>
      run(() => new Promise<void>((resolve) => releases.push(resolve))),
    );
    // 5 件が実行中（待ち）になるまで進める
    await vi.waitFor(() => expect(releases).toHaveLength(5));

    await expect(run(() => Promise.resolve())).rejects.toBeInstanceOf(AppError);
    await expect(run(() => Promise.resolve())).rejects.toMatchObject({ code: 'SERVICE_BUSY' });

    releases.forEach((r) => r());
    await Promise.all(pending);
    await expect(run(() => Promise.resolve('ok'))).resolves.toBe('ok');
  });

  it('本体が失敗しても同時数のカウントは戻る（枠が漏れない）', async () => {
    const { prisma } = fakePrisma();
    const run = createWriteTransaction(prisma, { maxConcurrentWrites: 1 });
    await expect(run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(run(() => Promise.resolve('ok'))).resolves.toBe('ok');
  });
});

describe('findSqlState', () => {
  it('Prisma の meta・cause の入れ子から SQLSTATE を見つける', () => {
    expect(findSqlState({ code: 'P2010', meta: { code: '55P03' } })).toBe('55P03');
    expect(findSqlState({ cause: { originalCode: '40001' } })).toBe('40001');
    expect(findSqlState({ cause: { cause: { sqlState: '23505' } } })).toBe('23505');
    // Prisma 7 + ドライバーアダプター（pg）で実際に返る形（lock_timeout の超過）
    expect(
      findSqlState({
        code: 'P2010',
        meta: {
          driverAdapterError: {
            name: 'DriverAdapterError',
            cause: { originalCode: '55P03', code: '55P03' },
          },
        },
      }),
    ).toBe('55P03');
  });
  it('Prisma 自身のエラーコード（P2002 など）は SQLSTATE として扱わない', () => {
    expect(findSqlState({ code: 'P2002' })).toBeUndefined();
  });
  it('文字列・null・循環の深すぎる入れ子でも落ちない', () => {
    expect(findSqlState('x')).toBeUndefined();
    expect(findSqlState(null)).toBeUndefined();
    const a: Record<string, unknown> = {};
    a['cause'] = a;
    expect(findSqlState(a)).toBeUndefined();
  });
});
