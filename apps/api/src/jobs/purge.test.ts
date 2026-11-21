import { describe, expect, it, vi } from 'vitest';
import {
  createJobLock,
  HOURLY_TARGETS,
  parseTargets,
  PURGE_TARGETS,
  runPurge,
  type JobLock,
} from './purge.js';

type Fake = Parameters<typeof runPurge>[0]['prisma'];

function fakeLock(acquired: boolean): { lock: JobLock; release: ReturnType<typeof vi.fn> } {
  const release = vi.fn(() => Promise.resolve());
  return { lock: { tryAcquire: () => Promise.resolve(acquired), release }, release };
}
const logger = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() });

describe('parseTargets', () => {
  it('引数なしは全部、--hourly はセッションと取り込みだけ、--targets は指定どおり', () => {
    expect(parseTargets([])).toEqual(PURGE_TARGETS);
    expect(parseTargets(['--hourly'])).toEqual(HOURLY_TARGETS);
    expect(HOURLY_TARGETS).toEqual(['sessions', 'csv_imports']);
    expect(parseTargets(['--targets', 'sessions,login_throttles'])).toEqual([
      'sessions',
      'login_throttles',
    ]);
  });

  it('知らない引数・重複・同時指定は拒否する（RV7-003）', () => {
    expect(() => parseTargets(['--hourlyy'])).toThrow('知らない引数');
    expect(() => parseTargets(['--hourly', '--extra'])).toThrow('知らない引数');
    expect(() => parseTargets(['sessions'])).toThrow('知らない引数');
    expect(() => parseTargets(['--hourly', '--hourly'])).toThrow('重複');
    expect(() => parseTargets(['--targets', 'sessions', '--targets', 'notices'])).toThrow('重複');
    expect(() => parseTargets(['--hourly', '--targets', 'sessions'])).toThrow('同時');
    expect(() => parseTargets(['--targets', 'sessions,notices,sessions'])).toThrow('重複');
  });

  it('知らない対象・空の指定は拒否する', () => {
    expect(() => parseTargets(['--targets', 'users'])).toThrow('--targets');
    expect(() => parseTargets(['--targets', ''])).toThrow('--targets');
    expect(() => parseTargets(['--targets'])).toThrow('--targets');
  });

  it('全対象に、取り込み（SEC-101 ①）・セッション・ログイン試行・履歴・監査ログ・お知らせを含む', () => {
    expect([...PURGE_TARGETS].sort()).toEqual(
      [
        'audit_logs',
        'change_histories',
        'csv_imports',
        'login_throttles',
        'notices',
        'sessions',
      ].sort(),
    );
  });
});

describe('runPurge', () => {
  it('ロックを取れなければ何も削除せず skipped（重複起動を止める）。接続は必ず閉じる（RV7-004）', async () => {
    const executeRaw = vi.fn();
    const { lock, release } = fakeLock(false);
    const log = logger();
    const r = await runPurge({
      prisma: { $executeRaw: executeRaw, $queryRaw: vi.fn() } as Fake,
      lock,
      logger: log,
    });
    expect(r).toEqual({ status: 'skipped', reason: 'locked' });
    expect(executeRaw).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'skipped' }),
      expect.any(String),
    );
  });

  it('対象を順に実行し、件数と所要時間を構造化ログに出す。履歴・監査ログは 1万行未満で止まる', async () => {
    const queryRaw = vi.fn(() => Promise.resolve([{ n: 7 }]));
    const executeRaw = vi.fn(() => Promise.resolve(3));
    const { lock, release } = fakeLock(true);
    const log = logger();
    const r = await runPurge({
      prisma: { $executeRaw: executeRaw, $queryRaw: queryRaw } as Fake,
      lock,
      logger: log,
    });
    expect(r.status).toBe('done');
    if (r.status !== 'done') return;
    expect(r.steps.map((s) => [s.target, s.deleted])).toEqual([
      ['change_histories', 7],
      ['audit_logs', 7],
      ['notices', 3],
      ['sessions', 3],
      ['login_throttles', 3],
      ['csv_imports', 3],
    ]);
    expect(queryRaw).toHaveBeenCalledTimes(2); // 7 < 10,000 なので各 1 回
    expect(release).toHaveBeenCalledTimes(1);
    const last = log.info.mock.calls.at(-1)?.[0] as {
      ok: boolean;
      deleted: Record<string, number>;
    };
    expect(last.ok).toBe(true);
    expect(last.deleted['csv_imports']).toBe(3);
  });

  it('関数が 1万行を返す間は繰り返す（1万行未満になるまで）', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ n: 10_000 }])
      .mockResolvedValueOnce([{ n: 10_000 }])
      .mockResolvedValueOnce([{ n: 12 }]);
    const r = await runPurge({
      prisma: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as Fake,
      lock: fakeLock(true).lock,
      logger: logger(),
      targets: ['change_histories'],
    });
    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect(r).toMatchObject({
      status: 'done',
      steps: [{ target: 'change_histories', deleted: 20_012 }],
    });
  });

  it('途中で失敗したら、その対象で止めて例外を投げ、ロックは必ず解放する。失敗は ok: false で記録', async () => {
    const executeRaw = vi.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('boom'));
    const { lock, release } = fakeLock(true);
    const log = logger();
    await expect(
      runPurge({
        prisma: { $executeRaw: executeRaw, $queryRaw: vi.fn() } as Fake,
        lock,
        logger: log,
        targets: ['notices', 'sessions', 'csv_imports'],
      }),
    ).rejects.toThrow('boom');
    expect(executeRaw).toHaveBeenCalledTimes(2); // csv_imports には進まない
    expect(release).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ target: 'sessions', ok: false }),
      expect.any(String),
    );
  });
});

describe('runPurge の接続の解放（RV7-004）', () => {
  it('ロックの取得が例外になっても release する', async () => {
    const release = vi.fn(() => Promise.resolve());
    const lock: JobLock = {
      tryAcquire: () => Promise.reject(new Error('connect failed')),
      release,
    };
    await expect(
      runPurge({
        prisma: { $executeRaw: vi.fn(), $queryRaw: vi.fn() } as Fake,
        lock,
        logger: logger(),
      }),
    ).rejects.toThrow('connect failed');
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('1回の上限に達したら warn を出す（打ち切りが分かる。RV7-013）', async () => {
    const queryRaw = vi.fn(() => Promise.resolve([{ n: 10_000 }]));
    const log = logger();
    await runPurge({
      prisma: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as Fake,
      lock: fakeLock(true).lock,
      logger: log,
      targets: ['change_histories'],
    });
    expect(queryRaw).toHaveBeenCalledTimes(1_000);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ truncated: true }),
      expect.any(String),
    );
  });
});

describe('createJobLock', () => {
  it('接続に失敗しても error の受け手があり、release は例外にならない（RV7-004 (c)）', async () => {
    // 接続できないポート。tryAcquire は失敗し、プロセスは落ちない。
    const lock = createJobLock('postgresql://u:p@127.0.0.1:1/koutei_test');
    await expect(lock.tryAcquire()).rejects.toThrow();
    await expect(lock.release()).resolves.toBeUndefined();
  });

  it('接続しないまま release しても例外にならない', async () => {
    const lock = createJobLock('postgresql://u:p@localhost:5432/koutei_test');
    await expect(lock.release()).resolves.toBeUndefined();
  });
});
