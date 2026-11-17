/**
 * ルートの共通部品（インクリメント2以降：プロジェクト・工程・設定・お知らせ）。
 *  - パスの ID の検査（UUID でなければ 404。API 2.1）
 *  - 版番号の不一致（409 VERSION_CONFLICT）の本文（API 2.5）
 *  - 一意制約の違反（競合）→ 409 DUPLICATE_VALUE
 *  - 入力の検査を「ロックの外で行い、結果は後で投げる」部品（API 2.8 の判定の順序：アーカイブ中の 409 → 入力の 400）
 */
import type { FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import { fieldError, isUuid, toJstIso, type FieldErrorCode } from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import type { AuthContext } from '../auth/sessions.js';
import { findSqlState } from '../db/sql-state.js';

export function authOf(req: FastifyRequest): AuthContext {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth;
}

/** パスのパラメータ。UUID でなければ 404（存在しない対象と同じ。API 2.1）。 */
export function uuidParam(req: FastifyRequest, name: string): string {
  const v = (req.params as Record<string, unknown>)[name];
  if (typeof v !== 'string' || !isUuid(v)) throw new AppError('NOT_FOUND');
  return v;
}

/**
 * 入力を先に検査し、違反の送出は呼び出し側の好きな時点まで遅らせる。
 * API 2.8 の判定の順序は「対象・アーカイブの確認（404・409）→ 入力の検査（400）」。CPU だけの検査は
 * 書き込みのロックを取る前に済ませたいので、検査は先に行い、結果の取り出し（違反ならここで投げる）を後にする。
 */
export function deferInput<T>(schema: ZodType<T>, value: unknown): () => T {
  try {
    const parsed = parseInput(schema, value);
    return () => parsed;
  } catch (err) {
    return () => {
      throw err;
    };
  }
}

/** 版番号の不一致の本文に載せる、最後に更新した人・日時・現在の内容（API 2.5）。 */
export interface ConflictSource {
  resource:
    'project' | 'process' | 'status' | 'category' | 'setting' | 'notice' | 'task' | 'csv_import';
  id: string;
  deleted: boolean;
  currentVersion: number;
  updatedBy: { id: string; displayName: string } | null;
  updatedAt: Date;
  /** 現在の内容（API の形）。削除済みのときは null。 */
  current: unknown;
}

export function versionConflictError(c: ConflictSource): AppError {
  const when = toJstIso(c.updatedAt).replace('T', ' ').slice(0, 19);
  const verb = c.deleted ? '削除' : '更新';
  const next = c.deleted ? 'すでに削除されています。' : '最新の内容を読み込んでください。';
  return new AppError('VERSION_CONFLICT', {
    detail:
      c.updatedBy === null
        ? `他の人が先に${verb}しています。${next}`
        : `${c.updatedBy.displayName}さんが ${when} に${verb}しています。${next}`,
    conflict: {
      resource: c.resource,
      id: c.id,
      deleted: c.deleted,
      currentVersion: c.currentVersion,
      lastUpdatedBy: c.updatedBy,
      lastUpdatedAt: toJstIso(c.updatedAt),
      current: c.deleted ? null : c.current,
    },
  });
}

/** 一意制約の違反（23505）を、項目つきの 409 DUPLICATE_VALUE にする。違反でなければそのまま返す。 */
export function toDuplicateError(err: unknown, field: string): unknown {
  if (findSqlState(err) !== '23505') return err;
  return new AppError('DUPLICATE_VALUE', { errors: [fieldError(field, 'DUPLICATE')] });
}

/** 項目つきの 400 VALIDATION_FAILED（サーバーで初めて分かる誤り：参照先がない・日付の前後など）。 */
export function validationError(field: string, code: FieldErrorCode): AppError {
  const e = fieldError(field, code);
  return new AppError('VALIDATION_FAILED', {
    detail: '1 件の項目を確認してください。',
    errors: [e],
  });
}

/** 日本語の照合順序で並べる（DB の照合順序に依存しない。B-14）。 */
const COLLATOR = new Intl.Collator('ja');
export function compareJa(a: string, b: string): number {
  return COLLATOR.compare(a, b);
}
