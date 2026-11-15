import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  addMemberRequestSchema,
  createProcessRequestSchema,
  createProjectRequestSchema,
  deleteProcessQuerySchema,
  deleteQuerySchema,
  listProjectsQuerySchema,
  processListResponseSchema,
  reorderRequestSchema,
  updateProcessRequestSchema,
  updateProjectRequestSchema,
} from './projects.js';
import { zodIssuesToFieldErrors } from './validation.js';

const UUID = '3f1b1c5e-8f5b-4c43-9d45-1a2b3c4d5e6f';

/** 失敗したときの (項目, コード) の一覧。成功なら null。 */
function failures(schema: z.ZodType, input: unknown): string[] | null {
  const r = schema.safeParse(input);
  return r.success ? null : zodIssuesToFieldErrors(r.error).map((e) => `${e.field}:${e.code}`);
}

describe('createProjectRequestSchema（#20）', () => {
  const base = { name: '案件', categoryId: UUID };

  it('必須だけで通り、任意の項目は省略できる', () => {
    expect(createProjectRequestSchema.parse(base)).toEqual(base);
  });

  it('名前の境界：100文字は可、101文字は TOO_LONG、空は REQUIRED', () => {
    expect(createProjectRequestSchema.parse({ ...base, name: 'あ'.repeat(100) }).name).toHaveLength(
      100,
    );
    expect(failures(createProjectRequestSchema, { ...base, name: 'あ'.repeat(101) })).toEqual([
      'name:TOO_LONG',
    ]);
    expect(failures(createProjectRequestSchema, { ...base, name: ' ' })).toEqual(['name:REQUIRED']);
  });

  it('説明は改行を許し2000文字まで。空文字は INVALID_FORMAT（未入力は null）', () => {
    expect(createProjectRequestSchema.parse({ ...base, description: 'a\nb' }).description).toBe(
      'a\nb',
    );
    expect(createProjectRequestSchema.parse({ ...base, description: null }).description).toBeNull();
    expect(
      createProjectRequestSchema.parse({ ...base, description: 'あ'.repeat(2000) }),
    ).toBeTruthy();
    expect(
      failures(createProjectRequestSchema, { ...base, description: 'あ'.repeat(2001) }),
    ).toEqual(['description:TOO_LONG']);
    expect(failures(createProjectRequestSchema, { ...base, description: '' })).toEqual([
      'description:INVALID_FORMAT',
    ]);
  });

  it('日付：終了 < 開始は endDate の DATE_ORDER、同日は可、片方だけ・null は検査しない', () => {
    expect(
      failures(createProjectRequestSchema, {
        ...base,
        startDate: '2026-04-02',
        endDate: '2026-04-01',
      }),
    ).toEqual(['endDate:DATE_ORDER']);
    expect(
      createProjectRequestSchema.parse({ ...base, startDate: '2026-04-01', endDate: '2026-04-01' }),
    ).toBeTruthy();
    expect(createProjectRequestSchema.parse({ ...base, startDate: '2026-04-01' })).toBeTruthy();
    expect(
      createProjectRequestSchema.parse({ ...base, startDate: null, endDate: '2026-04-01' }),
    ).toBeTruthy();
    expect(failures(createProjectRequestSchema, { ...base, startDate: '2026-02-30' })).toEqual([
      'startDate:INVALID_FORMAT',
    ]);
    expect(failures(createProjectRequestSchema, { ...base, endDate: '2100-01-01' })).toEqual([
      'endDate:OUT_OF_RANGE',
    ]);
  });

  it('区分は UUID。未知の項目・必須の欠落は項目つきで失敗', () => {
    expect(failures(createProjectRequestSchema, { ...base, categoryId: 'x' })).toEqual([
      'categoryId:INVALID_FORMAT',
    ]);
    expect(failures(createProjectRequestSchema, {})).toEqual([
      'name:REQUIRED',
      'categoryId:REQUIRED',
    ]);
    expect(failures(createProjectRequestSchema, { ...base, version: 1 })).toEqual([
      'version:UNKNOWN_FIELD',
    ]);
  });
});

describe('updateProjectRequestSchema（#22）', () => {
  it('版だけで通る（省略＝変更なし）。必須の項目に null は不可、任意の項目は null で未入力', () => {
    expect(updateProjectRequestSchema.parse({ version: 1 })).toEqual({ version: 1 });
    expect(failures(updateProjectRequestSchema, { version: 1, name: null })).toEqual([
      'name:INVALID_TYPE',
    ]);
    expect(failures(updateProjectRequestSchema, { version: 1, categoryId: null })).toEqual([
      'categoryId:INVALID_TYPE',
    ]);
    expect(
      updateProjectRequestSchema.parse({
        version: 1,
        description: null,
        startDate: null,
        endDate: null,
      }),
    ).toEqual({
      version: 1,
      description: null,
      startDate: null,
      endDate: null,
    });
  });

  it('版は必須の1以上の整数', () => {
    expect(failures(updateProjectRequestSchema, {})).toEqual(['version:REQUIRED']);
    expect(failures(updateProjectRequestSchema, { version: 0 })).toEqual(['version:OUT_OF_RANGE']);
    expect(failures(updateProjectRequestSchema, { version: 1.5 })).toEqual([
      'version:INVALID_TYPE',
    ]);
    expect(failures(updateProjectRequestSchema, { version: '1' })).toEqual([
      'version:INVALID_TYPE',
    ]);
  });

  it('両方の日付が送られたときは前後を検査する', () => {
    expect(
      failures(updateProjectRequestSchema, {
        version: 1,
        startDate: '2026-05-01',
        endDate: '2026-04-30',
      }),
    ).toEqual(['endDate:DATE_ORDER']);
  });
});

describe('工程・メンバー・並べ替えの入力', () => {
  it('工程名：100文字まで。親を指す項目は UNKNOWN_FIELD', () => {
    expect(createProcessRequestSchema.parse({ name: 'あ'.repeat(100) })).toBeTruthy();
    expect(failures(createProcessRequestSchema, { name: 'あ'.repeat(101) })).toEqual([
      'name:TOO_LONG',
    ]);
    expect(failures(createProcessRequestSchema, { name: 'a', parentId: UUID })).toEqual([
      'parentId:UNKNOWN_FIELD',
    ]);
    expect(failures(updateProcessRequestSchema, { name: 'a' })).toEqual(['version:REQUIRED']);
  });

  it('メンバー追加は userId（UUID）だけ', () => {
    expect(addMemberRequestSchema.parse({ userId: UUID })).toEqual({ userId: UUID });
    expect(failures(addMemberRequestSchema, { userId: 'x' })).toEqual(['userId:INVALID_FORMAT']);
    expect(failures(addMemberRequestSchema, {})).toEqual(['userId:REQUIRED']);
  });

  it('並べ替え：items は ID と版の配列。項目の位置が items[0].version の形で出る。1000件まで', () => {
    expect(reorderRequestSchema.parse({ items: [] })).toEqual({ items: [] });
    expect(reorderRequestSchema.parse({ items: [{ id: UUID, version: 2 }] }).items).toHaveLength(1);
    expect(failures(reorderRequestSchema, {})).toEqual(['items:REQUIRED']);
    expect(failures(reorderRequestSchema, { items: [{ id: UUID, version: 'a' }] })).toEqual([
      'items[0].version:INVALID_TYPE',
    ]);
    const many = Array.from({ length: 1001 }, () => ({ id: UUID, version: 1 }));
    expect(failures(reorderRequestSchema, { items: many })).toEqual(['items:TOO_LONG']);
  });

  it('クエリ：version は必須の整数文字列、moveTasksToNone は true／false（既定 false）、includeArchived も同様', () => {
    expect(deleteQuerySchema.parse({ version: '3' })).toEqual({ version: 3 });
    expect(failures(deleteQuerySchema, {})).toEqual(['version:REQUIRED']);
    expect(failures(deleteQuerySchema, { version: 'abc' })).toEqual(['version:INVALID_FORMAT']);
    expect(failures(deleteQuerySchema, { version: '0' })).toEqual(['version:OUT_OF_RANGE']);
    expect(failures(deleteQuerySchema, { version: '1', x: '1' })).toEqual(['x:UNKNOWN_FIELD']);
    expect(deleteProcessQuerySchema.parse({ version: '1' })).toEqual({
      version: 1,
      moveTasksToNone: false,
    });
    expect(
      deleteProcessQuerySchema.parse({ version: '1', moveTasksToNone: 'true' }).moveTasksToNone,
    ).toBe(true);
    expect(failures(deleteProcessQuerySchema, { version: '1', moveTasksToNone: 'yes' })).toEqual([
      'moveTasksToNone:INVALID_FORMAT',
    ]);
    expect(listProjectsQuerySchema.parse({})).toEqual({ includeArchived: false });
    expect(listProjectsQuerySchema.parse({ includeArchived: 'true' })).toEqual({
      includeArchived: true,
    });
  });
});

describe('processListResponseSchema（#28。taskCount は API v0.8）', () => {
  const item = {
    id: UUID,
    projectId: UUID,
    name: '設計',
    sortOrder: 1,
    version: 1,
    updatedAt: '2026-11-15T10:00:00+09:00',
    lastUpdatedBy: null,
  };
  it('各行に taskCount（整数）が必要', () => {
    expect(
      processListResponseSchema.parse({ items: [{ ...item, taskCount: 0 }] }).items[0]?.taskCount,
    ).toBe(0);
    expect(failures(processListResponseSchema, { items: [item] })).toEqual([
      'items[0].taskCount:REQUIRED',
    ]);
  });
});

describe('プロジェクトの説明の不可視文字（SEC-069）', () => {
  it('説明は U+202E・U+2028 を INVALID_FORMAT にし、改行は通す', () => {
    const base = { name: '案件', categoryId: UUID };
    expect(failures(createProjectRequestSchema, { ...base, description: 'a\u202Eb' })).toEqual([
      'description:INVALID_FORMAT',
    ]);
    expect(failures(createProjectRequestSchema, { ...base, description: 'a\u2028b' })).toEqual([
      'description:INVALID_FORMAT',
    ]);
    expect(createProjectRequestSchema.parse({ ...base, description: 'a\nb' }).description).toBe(
      'a\nb',
    );
    expect(failures(createProjectRequestSchema, { name: 'a\u200Bb', categoryId: UUID })).toEqual([
      'name:INVALID_FORMAT',
    ]);
  });
});
