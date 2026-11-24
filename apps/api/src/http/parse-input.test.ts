import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseInput } from './parse-input.js';
import { AppError } from './app-error.js';

// [TC-C05] 入力の検査の共通部品：正常は値を返し、違反は 400 VALIDATION_FAILED（項目ごとの errors[]）
describe('parseInput', () => {
  const schema = z.object({ name: z.string().min(1), n: z.number().int() });

  it('[TC-C05a] 正しい入力は検査後の値を返す', () => {
    expect(parseInput(schema, { name: 'a', n: 1 })).toEqual({ name: 'a', n: 1 });
  });

  it('[TC-C05b] 違反は AppError(VALIDATION_FAILED)。件数と項目ごとの errors を持つ', () => {
    let caught: unknown;
    try {
      parseInput(schema, { name: '', n: 1.5 });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(AppError);
    const err = caught as AppError;
    expect(err.code).toBe('VALIDATION_FAILED');
    expect(err.detail).toBe('2 件の項目を確認してください。');
    expect(err.errors).toHaveLength(2);
  });
});
