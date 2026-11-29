/**
 * 要求スキーマの文字列の項目に NUL（U+0000）を入れると失敗することの機械的な確認（SEC-209・BUG-011）。
 * PostgreSQL の text・jsonb は NUL を扱えず、検査を通ると 500 になるため。
 * 要求スキーマを足したら、下の SAMPLES に有効な見本を足す（足し忘れは「網羅」の試験が落とす）。
 */
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import * as shared from './index.js';

const NUL = '\u0000';
const UUID = '00000000-0000-4000-8000-000000000001';
const T1 = '2026-01-01T09:00:00+09:00';
const T2 = '2026-01-02T09:00:00+09:00';

/** 有効な見本（すべての文字列の項目を含める）。 */
const SAMPLES: Record<string, unknown> = {
  loginRequestSchema: { loginId: 'user1', password: 'pw' },
  changePasswordRequestSchema: { currentPassword: 'a', newPassword: 'b' },
  totpCodeRequestSchema: { code: '123456' },
  enrollRequestSchema: { enrollmentCode: 'ABCD2345EFGH6789' },
  createUserRequestSchema: {
    loginId: 'user1',
    displayName: '名前',
    role: 'member',
    initialPassword: 'x',
  },
  updateUserRequestSchema: { version: 1, displayName: '名前', role: 'member' },
  versionRequestSchema: { version: 1 },
  passwordResetRequestSchema: { version: 1, initialPassword: 'x' },
  assigneeMappingRequestSchema: { version: 1, mappings: [{ sourceName: '甲', userId: UUID }] },
  commitImportRequestSchema: { version: 1 },
  createProjectRequestSchema: {
    name: 'P',
    categoryId: UUID,
    description: '説明',
    startDate: '2026-01-01',
    endDate: '2026-01-02',
  },
  updateProjectRequestSchema: {
    version: 1,
    name: 'P',
    categoryId: UUID,
    description: '説明',
    startDate: '2026-01-01',
    endDate: '2026-01-02',
  },
  addMemberRequestSchema: { userId: UUID },
  createProcessRequestSchema: { name: '工程' },
  updateProcessRequestSchema: { version: 1, name: '工程' },
  reorderRequestSchema: { items: [{ id: UUID, version: 1 }] },
  createStatusRequestSchema: { name: '状態', isDone: false },
  updateStatusRequestSchema: { version: 1, name: '状態', isDone: false },
  createCategoryRequestSchema: { name: '区分' },
  updateCategoryRequestSchema: { version: 1, name: '区分' },
  updateDueSoonDaysRequestSchema: { version: 1, value: 3 },
  createNoticeRequestSchema: {
    body: '本文',
    displayFrom: T1,
    displayUntil: T2,
    maintenanceStart: T1,
    maintenanceEnd: T2,
  },
  updateNoticeRequestSchema: {
    version: 1,
    body: '本文',
    displayFrom: T1,
    displayUntil: T2,
    maintenanceStart: T1,
    maintenanceEnd: T2,
  },
  bulkStatusesRequestSchema: {
    baseCursor: 0,
    items: [{ id: UUID, version: 1, name: '状態', isDone: false }],
  },
  bulkCategoriesRequestSchema: {
    baseCursor: 0,
    items: [{ id: UUID, version: 1, name: '区分' }],
  },
  createTaskRequestSchema: {
    projectId: UUID,
    name: 'T',
    statusId: UUID,
    processId: UUID,
    plannedStartDate: '2026-01-01',
    plannedEndDate: '2026-01-02',
    plannedAssigneeId: UUID,
    actualAssigneeId: UUID,
    actualStartAt: T1,
    actualEndAt: T2,
    memo: 'メモ',
  },
  updateTaskRequestSchema: {
    version: 1,
    name: 'T',
    statusId: UUID,
    processId: UUID,
    plannedStartDate: '2026-01-01',
    plannedEndDate: '2026-01-02',
    plannedAssigneeId: UUID,
    actualAssigneeId: UUID,
    actualStartAt: T1,
    actualEndAt: T2,
    memo: 'メモ',
  },
  moveTaskRequestSchema: { version: 1, statusId: UUID, beforeTaskId: UUID, afterTaskId: UUID },
};

/**
 * NUL を入れても、スキーマでは断らない項目（理由つき）。いずれも DB の text には入らない。
 * - 秘密の項目：パスワードなどは制限せず、ハッシュ化して保存・照合する（試験 control-chars.db.test.ts #4・#10・SEC-209）。
 * - 登録コード：メモリ上で照合し、DB に渡さない（同 #6）。
 * - 担当者の対応づけの sourceName：サーバーが取り込み済みの名前と照合して 400 にする（同 #61）。
 */
const EXEMPT = new Set([
  'loginRequestSchema.password',
  'changePasswordRequestSchema.currentPassword',
  'changePasswordRequestSchema.newPassword',
  'createUserRequestSchema.initialPassword',
  'passwordResetRequestSchema.initialPassword',
  'enrollRequestSchema.enrollmentCode',
  'assigneeMappingRequestSchema.mappings.0.sourceName',
]);

/** 文字列の葉のパス（"a.b.0.c"）を集める。 */
function stringPaths(v: unknown, prefix: string[] = []): string[][] {
  if (typeof v === 'string') return [prefix];
  if (Array.isArray(v)) return v.flatMap((x, i) => stringPaths(x, [...prefix, String(i)]));
  if (v !== null && typeof v === 'object') {
    return Object.entries(v).flatMap(([k, x]) => stringPaths(x, [...prefix, k]));
  }
  return [];
}

function withValue(v: unknown, path: string[], value: string): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path as [string, ...string[]];
  if (Array.isArray(v)) {
    const arr = v as unknown[];
    return arr.map((x, i) => (String(i) === head ? withValue(x, rest, value) : x));
  }
  const o = v as Record<string, unknown>;
  return { ...o, [head]: withValue(o[head], rest, value) };
}

const requestSchemas = Object.entries(shared).filter(([name]) =>
  name.endsWith('RequestSchema'),
) as [string, ZodType][];

describe('要求スキーマの NUL（SEC-209）', () => {
  it('網羅：すべての *RequestSchema に見本がある（足し忘れを防ぐ）', () => {
    expect(requestSchemas.map(([n]) => n).sort()).toEqual(Object.keys(SAMPLES).sort());
  });

  it.each(requestSchemas)('%s：見本は有効（試験の前提）', (name, schema) => {
    const r = schema.safeParse(SAMPLES[name]);
    expect(r.success, JSON.stringify(r.error?.issues)).toBe(true);
  });

  const cases = requestSchemas.flatMap(([name, schema]) =>
    stringPaths(SAMPLES[name])
      .map((p) => [`${name}.${p.join('.')}`, name, schema, p] as const)
      .filter(([id]) => !EXEMPT.has(id)),
  );

  it('対象の項目がある（空振りの防止）', () => {
    expect(cases.length).toBeGreaterThan(40);
  });

  it.each(cases)('%s に NUL を入れると失敗する', (_id, name, schema, path) => {
    const sample = SAMPLES[name];
    const orig = path.reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], sample);
    for (const bad of [`${orig as string}${NUL}`, `${NUL}${orig as string}`, NUL]) {
      expect(schema.safeParse(withValue(sample, path, bad)).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });
});
