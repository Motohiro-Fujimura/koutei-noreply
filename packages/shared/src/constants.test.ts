import { describe, expect, it } from 'vitest';
import {
  INITIAL_CATEGORIES,
  INITIAL_STATUSES,
  CSV_COMMIT_LOCK_KEY,
  JOB_LOCK_KEY,
  LOGIN_ID_PATTERN,
  WRITE_LIMITS,
  WRITE_LOCK_KEY,
  EXPORT_LIMITS,
  HISTORY_REDACTED_VALUE,
  SECURITY_LOG_EVENTS,
  CONTENT_SECURITY_POLICY,
  ENROLL_CODE_LENGTH,
  STRONG_ENROLL_CODE_LENGTH,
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
  it('CSV 出力の制限は正の整数（SEC-098 ③。暫定値）。同時数は利用者ごとの 1 本より大きい', () => {
    for (const v of Object.values(EXPORT_LIMITS)) expect(Number.isInteger(v) && v > 0).toBe(true);
    expect(EXPORT_LIMITS.maxConcurrent).toBeGreaterThanOrEqual(2);
  });
  it('伏せ字の文は DB の関数（マイグレーション 0008）と同じ', () => {
    expect(HISTORY_REDACTED_VALUE).toBe('（管理者が伏せ字にしました）');
  });
  it('警報用の事象の名前は重複しない（アラームの条件になるため、名前を変えない）', () => {
    expect(new Set(SECURITY_LOG_EVENTS).size).toBe(SECURITY_LOG_EVENTS.length);
    expect(SECURITY_LOG_EVENTS).toContain('admin_account_locked');
  });
  it('CSP は既定を拒否し、必要な取得元だけを自分のオリジンに限る（SEC-122。画面の確認スクリプトも同じ値を読む）', () => {
    expect(typeof CONTENT_SECURITY_POLICY).toBe('string');
    const d = new Map(
      CONTENT_SECURITY_POLICY.split('; ').map((x) => {
        const [name, ...values] = x.split(' ');
        return [name, values.join(' ')] as const;
      }),
    );
    expect(d.get('default-src')).toBe("'none'");
    expect(d.get('base-uri')).toBe("'none'");
    for (const n of ['script-src', 'style-src', 'font-src', 'connect-src', 'manifest-src']) {
      expect(d.get(n), n).toBe("'self'");
    }
    expect(d.get('img-src')).toBe("'self' data:");
    expect(d.get('frame-ancestors')).toBe("'none'");
    expect(d.get('object-src')).toBe("'none'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-|https?:|\*/);
  });
});

describe('登録コードの長さ（RV7-014）', () => {
  it('画面発行は16文字、運用 CLI 発行は26文字', () => {
    expect(ENROLL_CODE_LENGTH).toBe(16);
    expect(STRONG_ENROLL_CODE_LENGTH).toBe(26);
  });
});
