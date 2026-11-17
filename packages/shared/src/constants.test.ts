import { describe, expect, it } from 'vitest';
import {
  INITIAL_CATEGORIES,
  INITIAL_STATUSES,
  CSV_COMMIT_LOCK_KEY,
  JOB_LOCK_KEY,
  LOGIN_ID_PATTERN,
  WRITE_LIMITS,
  WRITE_LOCK_KEY,
} from './constants.js';

describe('定数', () => {
  it('初期の状態は設計どおり5つで、完了扱いは「完了」だけ（REQ-016）', () => {
    expect(INITIAL_STATUSES.map((s) => s.name)).toEqual([
      '未対応',
      '対応中',
      '対応済み',
      '確認済み',
      '完了',
    ]);
    expect(INITIAL_STATUSES.filter((s) => s.isDone).map((s) => s.name)).toEqual(['完了']);
  });
  it('初期の区分は3つ', () => {
    expect(INITIAL_CATEGORIES).toEqual(['新規開発', '保守運用', '改善提案']);
  });
  it('advisory lock のキーは異なる整数', () => {
    expect(WRITE_LOCK_KEY).not.toBe(JOB_LOCK_KEY);
    // CSV 確定の専用のロックは、ほかの 2 つと別の値（RV5-004）。
    expect(CSV_COMMIT_LOCK_KEY).not.toBe(WRITE_LOCK_KEY);
    expect(CSV_COMMIT_LOCK_KEY).not.toBe(JOB_LOCK_KEY);
    expect(Number.isSafeInteger(CSV_COMMIT_LOCK_KEY)).toBe(true);
    expect(Number.isSafeInteger(WRITE_LOCK_KEY)).toBe(true);
  });
  it('書き込みの上限は ADR-005 の値', () => {
    expect(WRITE_LIMITS.lockTimeoutMs).toBe(3000);
    expect(WRITE_LIMITS.statementTimeoutMs).toBe(5000);
    expect(WRITE_LIMITS.csvCommitStatementTimeoutMs).toBe(60000);
    expect(WRITE_LIMITS.maxConcurrentWrites).toBe(5);
  });
  it('ログイン ID の形式', () => {
    expect(LOGIN_ID_PATTERN.test('abc')).toBe(true);
    expect(LOGIN_ID_PATTERN.test('Abc')).toBe(false);
  });
});
