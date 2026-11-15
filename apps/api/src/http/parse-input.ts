import type { ZodType } from 'zod';
import { zodIssuesToFieldErrors } from '@app/shared';
import { AppError } from './app-error.js';

/**
 * 利用者の入力（本文・クエリ・パス）を zod で検査する共通部品。違反は 400 VALIDATION_FAILED（項目ごとの
 * errors[]）の AppError にする。入力以外の zod の失敗（設定・DB の値など）には使わない（RV0-010）。
 */
export function parseInput<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const errors = zodIssuesToFieldErrors(result.error);
  throw new AppError('VALIDATION_FAILED', {
    detail: `${errors.length} 件の項目を確認してください。`,
    errors,
  });
}
