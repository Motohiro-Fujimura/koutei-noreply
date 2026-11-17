import { describe, expect, it } from 'vitest';
import { CSV_LIMITS, type CsvRowError } from '@app/shared';
import type { ValidationRefs, ValidationResult } from './validate.js';
import { validateCsvInWorker } from './validate-in-worker.js';

/**
 * 作業用スレッドでの検査（SEC-097 ⑤）。強制的な打ち切り（terminate）と、メインのイベントループが止まらないことを確かめる。
 * 検査そのものの規則は validate.test.ts（同じ関数を直接呼ぶ）で見ている。
 */
const refs: ValidationRefs = {
  statusNames: ['未対応', '完了'],
  categoryNames: new Set(['新規開発']),
  projects: new Map([
    [
      '既存',
      { id: 'p-1', categoryName: '新規開発', isArchived: false, processNames: new Set(['設計']) },
    ],
  ]),
  users: new Map([['山田太郎', { id: 'u-1', displayName: '山田太郎' }]]),
};

const utf8 = (text: string): Uint8Array => Buffer.from(text, 'utf8');
const errorsOf = (r: ValidationResult): CsvRowError[] => {
  if (r.ok) throw new Error('エラーのはずが成功');
  return r.errors;
};
const FIVE_MB = 5 * 1024 * 1024;

describe('作業用スレッドでの検査', () => {
  it('結果は直接呼んだ場合と同じ形で返る（Map・Set の参照データがスレッドへ渡る）', async () => {
    const text =
      '案件区分,案件名,タスク,予定担当者\r\n新規開発,既存,T1,山田太郎\r\n新規開発,新規,T2,Ｚ\r\n';
    const r = await validateCsvInWorker(utf8(text), refs);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    expect(r.rows).toHaveLength(2);
    expect(r.summary.matchedAssignees).toEqual([
      {
        userId: 'u-1',
        normalizedName: '山田太郎',
        displayName: '山田太郎',
        projectNames: ['既存'],
      },
    ]);
    expect(r.summary.unmatchedAssignees.map((u) => u.sourceName)).toEqual(['Z']);
  });

  it('検査の誤りも返る（誤りの総数・コードごとの数つき）', async () => {
    const r = await validateCsvInWorker(utf8('案件区分,案件名,タスク\r\n,A,\r\n'), refs);
    if (r.ok) throw new Error('エラーのはず');
    expect(r.totalErrors).toBe(2);
    expect(r.codeCounts).toEqual({ REQUIRED: 2 });
  });

  it('5MB のコンマだけの行 → CSV_TOO_MANY_COLUMNS が 10 秒以内に返る', async () => {
    const started = Date.now();
    const r = await validateCsvInWorker(utf8(`${','.repeat(FIVE_MB - 2)}\r\n`), refs);
    expect(errorsOf(r)[0]?.code).toBe('CSV_TOO_MANY_COLUMNS');
    expect(Date.now() - started).toBeLessThan(CSV_LIMITS.parseTimeLimitMs);
  });

  it('時間を超えたらスレッドを強制的に止め、CSV_TIMEOUT を返す（スレッドの中の判定が効かなくても）', async () => {
    // 5,000 行の正しい CSV は、スレッドの起動も含めて 100ms では終わらない。スレッドの中の時間の判定は長くして、
    // 外からの terminate だけが働く状況にする。
    const body = Array.from({ length: 5_000 }, (_, i) => `新規開発,P${i % 20},T${i}`).join('\r\n');
    const started = Date.now();
    const r = await validateCsvInWorker(utf8(`案件区分,案件名,タスク\r\n${body}\r\n`), refs, {
      timeLimitMs: 100,
      innerTimeLimitMs: 600_000,
    });
    expect(errorsOf(r)[0]?.code).toBe('CSV_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(2_000);
    // 止めた後も、次の検査は普通に動く。
    const next = await validateCsvInWorker(
      utf8('案件区分,案件名,タスク\r\n新規開発,既存,T\r\n'),
      refs,
    );
    expect(next.ok).toBe(true);
  });

  it('検査の最中も、メインのイベントループは止まらない（タイマーが遅れずに動く）', async () => {
    const body = Array.from({ length: 5_000 }, (_, i) => `新規開発,P${i % 20},T${i}`).join('\r\n');
    let maxGap = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 10);
    try {
      const r = await validateCsvInWorker(utf8(`案件区分,案件名,タスク\r\n${body}\r\n`), refs);
      expect(r.ok).toBe(true);
    } finally {
      clearInterval(timer);
    }
    // 同期で動かすと、5,000 行の検査の間（数百ミリ秒〜）タイマーが止まる。スレッドなら 10ms 間隔がほぼ保たれる。
    expect(maxGap).toBeLessThan(300);
  });
});
