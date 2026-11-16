import type { ZodType } from 'zod';
import { describe, expect, it } from 'vitest';
import { zodIssuesToFieldErrors } from './validation.js';
import {
  addDaysToDateOnly,
  createTaskRequestSchema,
  dueState,
  hoursVariance,
  kanbanQuerySchema,
  listTasksQuerySchema,
  moveTaskRequestSchema,
  updateTaskRequestSchema,
} from './tasks.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

/** 違反の `field:code` の一覧（通れば null）。 */
function failures(schema: ZodType, value: unknown): string[] | null {
  const r = schema.safeParse(value);
  return r.success ? null : zodIssuesToFieldErrors(r.error).map((e) => `${e.field}:${e.code}`);
}

describe('タスクの登録（API 4.4。境界値は REQ-014 の受入基準）', () => {
  const base = { projectId: ID, name: 'タスク' };

  it('最小の登録（projectId と name だけ）は通る', () => {
    expect(failures(createTaskRequestSchema, base)).toBeNull();
  });

  it('projectId・name は必須。タスク名は100文字まで（101文字は TOO_LONG）', () => {
    expect(failures(createTaskRequestSchema, {})).toEqual(['projectId:REQUIRED', 'name:REQUIRED']);
    expect(failures(createTaskRequestSchema, { ...base, name: 'あ'.repeat(100) })).toBeNull();
    expect(failures(createTaskRequestSchema, { ...base, name: 'あ'.repeat(101) })).toEqual([
      'name:TOO_LONG',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, name: '   ' })).toEqual(['name:REQUIRED']);
  });

  it('進捗率：0・100 は通り、-1・101 は OUT_OF_RANGE、小数は INVALID_TYPE', () => {
    for (const p of [0, 100])
      expect(failures(createTaskRequestSchema, { ...base, progress: p })).toBeNull();
    for (const p of [-1, 101]) {
      expect(failures(createTaskRequestSchema, { ...base, progress: p })).toEqual([
        'progress:OUT_OF_RANGE',
      ]);
    }
    expect(failures(createTaskRequestSchema, { ...base, progress: 1.5 })).toEqual([
      'progress:INVALID_TYPE',
    ]);
  });

  it('工数：0・999.99・1.33 は通り、-1・1000 は OUT_OF_RANGE、0.333 は DECIMAL_SCALE、数値は INVALID_TYPE', () => {
    for (const h of ['0', '999.99', '1.33']) {
      expect(failures(createTaskRequestSchema, { ...base, plannedHours: h })).toBeNull();
    }
    expect(failures(createTaskRequestSchema, { ...base, plannedHours: '-1' })).toEqual([
      'plannedHours:OUT_OF_RANGE',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, actualHours: '1000' })).toEqual([
      'actualHours:OUT_OF_RANGE',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, plannedHours: '0.333' })).toEqual([
      'plannedHours:DECIMAL_SCALE',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, plannedHours: 8 })).toEqual([
      'plannedHours:INVALID_TYPE',
    ]);
    expect(createTaskRequestSchema.parse({ ...base, plannedHours: '8' }).plannedHours).toBe('8.00');
  });

  it('予定日：終了 < 開始は plannedEndDate の DATE_ORDER。同日・片方だけは通る', () => {
    expect(
      failures(createTaskRequestSchema, {
        ...base,
        plannedStartDate: '2026-12-02',
        plannedEndDate: '2026-12-01',
      }),
    ).toEqual(['plannedEndDate:DATE_ORDER']);
    expect(
      failures(createTaskRequestSchema, {
        ...base,
        plannedStartDate: '2026-12-01',
        plannedEndDate: '2026-12-01',
      }),
    ).toBeNull();
    expect(failures(createTaskRequestSchema, { ...base, plannedEndDate: '2026-12-01' })).toBeNull();
    expect(failures(createTaskRequestSchema, { ...base, plannedEndDate: '2026-02-30' })).toEqual([
      'plannedEndDate:INVALID_FORMAT',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, plannedEndDate: '2100-01-01' })).toEqual([
      'plannedEndDate:OUT_OF_RANGE',
    ]);
  });

  it('実績日時：分未満は INVALID_FORMAT、終了 < 開始は actualEndAt の DATETIME_ORDER', () => {
    expect(
      failures(createTaskRequestSchema, { ...base, actualStartAt: '2026-11-01T09:00:30+09:00' }),
    ).toEqual(['actualStartAt:INVALID_FORMAT']);
    expect(
      failures(createTaskRequestSchema, {
        ...base,
        actualStartAt: '2026-11-01T10:00:00+09:00',
        actualEndAt: '2026-11-01T09:59:00+09:00',
      }),
    ).toEqual(['actualEndAt:DATETIME_ORDER']);
    expect(
      failures(createTaskRequestSchema, {
        ...base,
        actualStartAt: '2026-11-01T10:00:00+09:00',
        actualEndAt: '2026-11-01T10:00:00+09:00',
      }),
    ).toBeNull();
  });

  it('メモ：2,000文字まで・改行可。2,001文字は TOO_LONG。CR LF は LF に統一。空文字は INVALID_FORMAT', () => {
    expect(failures(createTaskRequestSchema, { ...base, memo: 'あ'.repeat(2000) })).toBeNull();
    expect(failures(createTaskRequestSchema, { ...base, memo: 'あ'.repeat(2001) })).toEqual([
      'memo:TOO_LONG',
    ]);
    expect(createTaskRequestSchema.parse({ ...base, memo: '1行目\r\n2行目\r3行目' }).memo).toBe(
      '1行目\n2行目\n3行目',
    );
    expect(failures(createTaskRequestSchema, { ...base, memo: '' })).toEqual([
      'memo:INVALID_FORMAT',
    ]);
    expect(createTaskRequestSchema.parse({ ...base, memo: null }).memo).toBeNull();
  });

  it('メモは複数行の集合：双方向制御・タグ文字は拒否、ゼロ幅・方向マークは通る', () => {
    const rlo = String.fromCodePoint(0x202e);
    const tag = String.fromCodePoint(0xe0041);
    const zwsp = String.fromCodePoint(0x200b);
    expect(failures(createTaskRequestSchema, { ...base, memo: `a${rlo}b` })).toEqual([
      'memo:INVALID_FORMAT',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, memo: `a${tag}b` })).toEqual([
      'memo:INVALID_FORMAT',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, memo: `a${zwsp}b` })).toBeNull();
    // タスク名は1行の集合なのでゼロ幅も拒否する
    expect(failures(createTaskRequestSchema, { ...base, name: `a${zwsp}b` })).toEqual([
      'name:INVALID_FORMAT',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, name: 'a\nb' })).toEqual([
      'name:INVALID_FORMAT',
    ]);
  });

  it('未知の項目は UNKNOWN_FIELD、null が許されない必須項目（name・statusId）', () => {
    expect(failures(createTaskRequestSchema, { ...base, version: 1 })).toEqual([
      'version:UNKNOWN_FIELD',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, name: null })).toEqual([
      'name:INVALID_TYPE',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, statusId: null })).toEqual([
      'statusId:INVALID_TYPE',
    ]);
    expect(failures(createTaskRequestSchema, { ...base, processId: null })).toBeNull();
  });
});

describe('タスクの編集（PATCH）', () => {
  it('version 必須。projectId は指定不可（UNKNOWN_FIELD）。変える項目だけでよい', () => {
    expect(failures(updateTaskRequestSchema, { name: 'x' })).toEqual(['version:REQUIRED']);
    expect(failures(updateTaskRequestSchema, { version: 1 })).toBeNull();
    expect(failures(updateTaskRequestSchema, { version: 1, projectId: ID })).toEqual([
      'projectId:UNKNOWN_FIELD',
    ]);
    expect(failures(updateTaskRequestSchema, { version: 0 })).toEqual(['version:OUT_OF_RANGE']);
    expect(failures(updateTaskRequestSchema, { version: 1, name: null })).toEqual([
      'name:INVALID_TYPE',
    ]);
  });

  it('null で未入力にできる項目と、省略（変更なし）を区別する', () => {
    const parsed = updateTaskRequestSchema.parse({ version: 2, plannedHours: null, memo: null });
    expect(parsed.plannedHours).toBeNull();
    expect(parsed.memo).toBeNull();
    expect('plannedEndDate' in parsed).toBe(false);
  });
});

describe('かんばんの移動（#37）', () => {
  it('version と statusId が必須。前後のカードは任意', () => {
    expect(failures(moveTaskRequestSchema, {})).toEqual(['version:REQUIRED', 'statusId:REQUIRED']);
    expect(failures(moveTaskRequestSchema, { version: 1, statusId: ID })).toBeNull();
    expect(
      failures(moveTaskRequestSchema, {
        version: 1,
        statusId: ID,
        beforeTaskId: ID2,
        afterTaskId: ID,
      }),
    ).toBeNull();
    expect(failures(moveTaskRequestSchema, { version: 1, statusId: ID, afterTaskId: 'x' })).toEqual(
      ['afterTaskId:INVALID_FORMAT'],
    );
  });
});

describe('一覧・かんばんのクエリ（API 4.5）', () => {
  it('既定値：limit 100・offset 0・includeArchived false・mine false', () => {
    const q = listTasksQuerySchema.parse({});
    expect(q).toMatchObject({ limit: 100, offset: 0, includeArchived: false, mine: false });
  });

  it('limit は1〜1000（1001・0 は OUT_OF_RANGE）。offset は0以上', () => {
    expect(listTasksQuerySchema.parse({ limit: '1000' }).limit).toBe(1000);
    expect(failures(listTasksQuerySchema, { limit: '1001' })).toEqual(['limit:OUT_OF_RANGE']);
    expect(failures(listTasksQuerySchema, { limit: '0' })).toEqual(['limit:OUT_OF_RANGE']);
    expect(failures(listTasksQuerySchema, { offset: '-1' })).toEqual(['offset:INVALID_FORMAT']);
  });

  it('projectId・statusId は繰り返せる（1つなら文字列でも可）。projectId は最大50', () => {
    expect(listTasksQuerySchema.parse({ projectId: ID }).projectId).toEqual([ID]);
    expect(listTasksQuerySchema.parse({ projectId: [ID, ID2] }).projectId).toEqual([ID, ID2]);
    const many = Array.from({ length: 51 }, () => ID);
    expect(failures(listTasksQuerySchema, { projectId: many })).toEqual(['projectId:TOO_LONG']);
    expect(failures(listTasksQuerySchema, { projectId: 'x' })).toEqual([
      'projectId[0]:INVALID_FORMAT',
    ]);
  });

  it('担当者の絞り込みは繰り返せて（最大50）、none（未設定）も受ける（RV3-006）', () => {
    for (const key of ['plannedAssigneeId', 'actualAssigneeId'] as const) {
      expect(listTasksQuerySchema.parse({ [key]: ID })[key]).toEqual([ID]);
      expect(listTasksQuerySchema.parse({ [key]: 'none' })[key]).toEqual(['none']);
      expect(listTasksQuerySchema.parse({ [key]: [ID, 'none', ID2] })[key]).toEqual([
        ID,
        'none',
        ID2,
      ]);
      expect(kanbanQuerySchema.parse({ [key]: [ID] })[key]).toEqual([ID]);
      const many = Array.from({ length: 51 }, () => ID);
      expect(failures(listTasksQuerySchema, { [key]: many })).toEqual([`${key}:TOO_LONG`]);
      expect(
        listTasksQuerySchema.parse({ [key]: Array.from({ length: 50 }, () => ID) }),
      ).toBeTruthy();
      expect(failures(listTasksQuerySchema, { [key]: 'x' })?.[0]).toMatch(new RegExp(`^${key}`));
      expect(failures(listTasksQuerySchema, { [key]: 'NONE' })).not.toBeNull();
      expect(failures(listTasksQuerySchema, { [key]: '' })).not.toBeNull();
    }
  });

  it('sort は項目:向き。未知の項目・向き・形式は INVALID_FORMAT', () => {
    expect(listTasksQuerySchema.parse({ sort: 'plannedEndDate:desc' }).sort).toEqual({
      field: 'plannedEndDate',
      direction: 'desc',
    });
    for (const bad of ['plannedEndDate', 'bogus:asc', 'name:up', 'name:asc:x']) {
      expect(failures(listTasksQuerySchema, { sort: bad }), bad).toEqual(['sort:INVALID_FORMAT']);
    }
  });

  it('due・真偽・日付の検査。未知のクエリは UNKNOWN_FIELD', () => {
    expect(failures(listTasksQuerySchema, { due: 'later' })).toEqual(['due:INVALID_FORMAT']);
    expect(failures(listTasksQuerySchema, { mine: 'yes' })).toEqual(['mine:INVALID_FORMAT']);
    expect(failures(listTasksQuerySchema, { plannedEndFrom: '2026-13-01' })).toEqual([
      'plannedEndFrom:INVALID_FORMAT',
    ]);
    expect(failures(listTasksQuerySchema, { bogus: '1' })).toEqual(['bogus:UNKNOWN_FIELD']);
  });

  it('かんばんは statusId・sort・limit・offset を受け付けない', () => {
    expect(failures(kanbanQuerySchema, { projectId: ID, mine: 'true' })).toBeNull();
    for (const key of ['statusId', 'sort', 'limit', 'offset']) {
      expect(failures(kanbanQuerySchema, { [key]: '1' }), key).toEqual([`${key}:UNKNOWN_FIELD`]);
    }
  });
});

describe('予実差異（データ編 2.12 (2)）', () => {
  it('どちらかが null なら null', () => {
    expect(hoursVariance(null, '1.00')).toBeNull();
    expect(hoursVariance('1.00', null)).toBeNull();
    expect(hoursVariance(null, null)).toBeNull();
  });

  it('実 − 予定を厳密に小数2桁で返す（符号の＋は付けない）', () => {
    expect(hoursVariance('8.00', '3.50')).toBe('-4.50');
    expect(hoursVariance('1.00', '2.50')).toBe('1.50');
    expect(hoursVariance('5.00', '5.00')).toBe('0.00');
    expect(hoursVariance('0.10', '0.20')).toBe('0.10'); // 浮動小数点なら 0.1 + 誤差になる組
    expect(hoursVariance('0.30', '0.10')).toBe('-0.20');
    expect(hoursVariance('999.99', '0.00')).toBe('-999.99');
    expect(hoursVariance('0.01', '0.00')).toBe('-0.01');
  });
});

describe('期限の判定（データ編 2.12 (3)。N=3、予定終了日 12/10 の例）', () => {
  const at = (today: string, isDone = false) =>
    dueState({ plannedEndDate: '2026-12-10', isDone, today, dueSoonDays: 3 });

  it('12/6 は対象外、12/7・12/8・12/10 は期限間近、12/11 は期限切れ', () => {
    expect(at('2026-12-06')).toBeNull();
    expect(at('2026-12-07')).toBe('soon');
    expect(at('2026-12-08')).toBe('soon');
    expect(at('2026-12-10')).toBe('soon');
    expect(at('2026-12-11')).toBe('overdue');
  });

  it('完了扱いは両方なし。予定終了日なしも対象外。N=0 は当日だけ期限間近', () => {
    expect(at('2026-12-11', true)).toBeNull();
    expect(at('2026-12-08', true)).toBeNull();
    expect(
      dueState({ plannedEndDate: null, isDone: false, today: '2026-12-11', dueSoonDays: 3 }),
    ).toBeNull();
    const zero = (today: string) =>
      dueState({ plannedEndDate: '2026-12-10', isDone: false, today, dueSoonDays: 0 });
    expect(zero('2026-12-10')).toBe('soon');
    expect(zero('2026-12-09')).toBeNull();
  });

  it('日数の加算は暦どおり（月・年またぎ、うるう日）', () => {
    expect(addDaysToDateOnly('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDaysToDateOnly('2028-02-27', 2)).toBe('2028-02-29');
    expect(addDaysToDateOnly('2026-03-01', -1)).toBe('2026-02-28');
  });
});
