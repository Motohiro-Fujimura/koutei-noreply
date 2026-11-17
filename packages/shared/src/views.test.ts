import type { ZodType } from 'zod';
import { describe, expect, it } from 'vitest';
import { zodIssuesToFieldErrors } from './validation.js';
import {
  dashboardQuerySchema,
  ganttQuerySchema,
  projectHistoryQuerySchema,
  syncQuerySchema,
  taskHistoryQuerySchema,
} from './views.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

/** 違反の `field:code` の一覧（通れば null）。 */
function failures(schema: ZodType, value: unknown): string[] | null {
  const r = schema.safeParse(value);
  return r.success ? null : zodIssuesToFieldErrors(r.error).map((e) => `${e.field}:${e.code}`);
}

describe('GET /sync のクエリ（API 4.8）', () => {
  it('since は必須。0 と大きな整数は通り、数値に直す', () => {
    expect(failures(syncQuerySchema, {})).toEqual(['since:REQUIRED']);
    expect(syncQuerySchema.parse({ since: '0' })).toEqual({ since: 0 });
    expect(syncQuerySchema.parse({ since: '1210' }).since).toBe(1210);
  });

  it('負・小数・文字・空・桁あふれは INVALID_FORMAT', () => {
    for (const since of ['-1', '1.5', 'abc', '', '1e3', ' 1', '1'.repeat(16)]) {
      expect(failures(syncQuerySchema, { since }), since).toEqual(['since:INVALID_FORMAT']);
    }
  });

  it('projectId は繰り返せる（1つなら配列にする）。UUID でなければ拒否、51件は TOO_LONG', () => {
    expect(syncQuerySchema.parse({ since: '0', projectId: ID }).projectId).toEqual([ID]);
    expect(syncQuerySchema.parse({ since: '0', projectId: [ID, ID2] }).projectId).toEqual([
      ID,
      ID2,
    ]);
    expect(failures(syncQuerySchema, { since: '0', projectId: 'x' })).toEqual([
      'projectId[0]:INVALID_FORMAT',
    ]);
    expect(failures(syncQuerySchema, { since: '0', projectId: Array(51).fill(ID) })).toEqual([
      'projectId:TOO_LONG',
    ]);
  });

  it('未知のクエリは拒否（UNKNOWN_FIELD）', () => {
    expect(failures(syncQuerySchema, { since: '0', limit: '1' })).toEqual(['limit:UNKNOWN_FIELD']);
  });
});

describe('ガントのクエリ（API 4.5 #42）', () => {
  it('共通の絞り込み（statusId を含む）を受け、sort・limit・offset は拒否する', () => {
    expect(
      failures(ganttQuerySchema, {
        projectId: [ID, ID2],
        statusId: ID,
        mine: 'true',
        due: 'overdue',
        plannedEndFrom: '2026-12-01',
      }),
    ).toBeNull();
    for (const key of ['sort', 'limit', 'offset']) {
      expect(failures(ganttQuerySchema, { [key]: '1' }), key).toEqual([`${key}:UNKNOWN_FIELD`]);
    }
  });
});

describe('ダッシュボードのクエリ（API 4.5 #43）', () => {
  it('projectId（繰り返し可）と mine だけ。ほかは未知のクエリとして拒否', () => {
    expect(dashboardQuerySchema.parse({})).toEqual({ mine: false });
    expect(dashboardQuerySchema.parse({ projectId: ID, mine: 'true' })).toEqual({
      projectId: [ID],
      mine: true,
    });
    for (const key of ['statusId', 'due', 'includeArchived', 'plannedAssigneeId', 'limit']) {
      expect(failures(dashboardQuerySchema, { [key]: ID }), key).toEqual([`${key}:UNKNOWN_FIELD`]);
    }
    expect(failures(dashboardQuerySchema, { mine: 'yes' })).toEqual(['mine:INVALID_FORMAT']);
  });
});

describe('変更履歴のクエリ（API 4.6）', () => {
  it('#39：limit は既定 50・最大 200（境界値）、offset は 0 以上', () => {
    expect(taskHistoryQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(taskHistoryQuerySchema.parse({ limit: '200' }).limit).toBe(200);
    expect(failures(taskHistoryQuerySchema, { limit: '201' })).toEqual(['limit:OUT_OF_RANGE']);
    expect(failures(taskHistoryQuerySchema, { limit: '0' })).toEqual(['limit:OUT_OF_RANGE']);
    expect(failures(taskHistoryQuerySchema, { offset: '-1' })).toEqual(['offset:INVALID_FORMAT']);
    expect(failures(taskHistoryQuerySchema, { entityType: 'task' })).toEqual([
      'entityType:UNKNOWN_FIELD',
    ]);
  });

  it('#40：entityType・taskId・operation・from・to を受ける。値の誤りは INVALID_FORMAT', () => {
    expect(
      failures(projectHistoryQuerySchema, {
        entityType: 'process',
        taskId: ID,
        operation: 'import',
        from: '2026-11-01',
        to: '2026-11-30',
      }),
    ).toBeNull();
    expect(failures(projectHistoryQuerySchema, { entityType: 'project' })).toEqual([
      'entityType:INVALID_FORMAT',
    ]);
    expect(failures(projectHistoryQuerySchema, { operation: 'purge' })).toEqual([
      'operation:INVALID_FORMAT',
    ]);
    expect(failures(projectHistoryQuerySchema, { taskId: 'x' })).toEqual(['taskId:INVALID_FORMAT']);
    // 操作者で絞る（RV5-002）。UUID 以外は 400。
    expect(failures(projectHistoryQuerySchema, { actorId: ID })).toBeNull();
    expect(failures(projectHistoryQuerySchema, { actorId: 'x' })).toEqual([
      'actorId:INVALID_FORMAT',
    ]);
    expect(failures(taskHistoryQuerySchema, { actorId: ID })).toEqual(['actorId:UNKNOWN_FIELD']);
    expect(failures(projectHistoryQuerySchema, { from: '2026-02-30' })).toEqual([
      'from:INVALID_FORMAT',
    ]);
  });

  it('#40：from が to より後なら DATE_ORDER（同じ日は通る）', () => {
    expect(failures(projectHistoryQuerySchema, { from: '2026-11-02', to: '2026-11-01' })).toEqual([
      'to:DATE_ORDER',
    ]);
    expect(
      failures(projectHistoryQuerySchema, { from: '2026-11-01', to: '2026-11-01' }),
    ).toBeNull();
  });
});
