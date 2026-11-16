import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  BULK_SETTINGS_MAX_ITEMS,
  bulkCategoriesRequestSchema,
  bulkStatusesRequestSchema,
  createCategoryRequestSchema,
  createNoticeRequestSchema,
  createStatusRequestSchema,
  listNoticesQuerySchema,
  noticeOrderIssues,
  updateCategoryRequestSchema,
  updateDueSoonDaysRequestSchema,
  updateNoticeRequestSchema,
  updateStatusRequestSchema,
} from './settings.js';
import { dateTimeSchema } from './schemas.js';
import { zodIssuesToFieldErrors } from './validation.js';

function failures(schema: z.ZodType, input: unknown): string[] | null {
  const r = schema.safeParse(input);
  return r.success ? null : zodIssuesToFieldErrors(r.error).map((e) => `${e.field}:${e.code}`);
}

describe('状態・区分', () => {
  it('状態名は30文字まで、isDone の既定は false', () => {
    expect(createStatusRequestSchema.parse({ name: 'あ'.repeat(30) }).isDone).toBe(false);
    expect(failures(createStatusRequestSchema, { name: 'あ'.repeat(31) })).toEqual([
      'name:TOO_LONG',
    ]);
    expect(failures(createStatusRequestSchema, { name: '' })).toEqual(['name:REQUIRED']);
    expect(failures(createStatusRequestSchema, { name: 'a', isDone: 'yes' })).toEqual([
      'isDone:INVALID_TYPE',
    ]);
    expect(updateStatusRequestSchema.parse({ version: 1 })).toEqual({ version: 1 });
    expect(updateStatusRequestSchema.parse({ version: 1, isDone: true, name: 'x' })).toEqual({
      version: 1,
      isDone: true,
      name: 'x',
    });
  });

  it('区分名は50文字まで。更新は版と名前が必須', () => {
    expect(createCategoryRequestSchema.parse({ name: 'あ'.repeat(50) })).toBeTruthy();
    expect(failures(createCategoryRequestSchema, { name: 'あ'.repeat(51) })).toEqual([
      'name:TOO_LONG',
    ]);
    expect(failures(updateCategoryRequestSchema, { name: 'x' })).toEqual(['version:REQUIRED']);
    expect(failures(updateCategoryRequestSchema, { version: 1 })).toEqual(['name:REQUIRED']);
  });
});

describe('updateDueSoonDaysRequestSchema（0〜14の整数）', () => {
  it('境界：0 と 14 は可。-1・15 は OUT_OF_RANGE', () => {
    expect(updateDueSoonDaysRequestSchema.parse({ version: 1, value: 0 }).value).toBe(0);
    expect(updateDueSoonDaysRequestSchema.parse({ version: 1, value: 14 }).value).toBe(14);
    expect(failures(updateDueSoonDaysRequestSchema, { version: 1, value: -1 })).toEqual([
      'value:OUT_OF_RANGE',
    ]);
    expect(failures(updateDueSoonDaysRequestSchema, { version: 1, value: 15 })).toEqual([
      'value:OUT_OF_RANGE',
    ]);
  });

  it('小数・文字列・null は INVALID_TYPE、欠落は REQUIRED', () => {
    for (const value of [3.5, '3', null]) {
      expect(failures(updateDueSoonDaysRequestSchema, { version: 1, value })).toEqual([
        'value:INVALID_TYPE',
      ]);
    }
    expect(failures(updateDueSoonDaysRequestSchema, { version: 1 })).toEqual(['value:REQUIRED']);
  });
});

describe('dateTimeSchema（お知らせの日時。秒まで可）', () => {
  it('オフセット付き・Z・秒つきを受け付け、UTC の一点にする', () => {
    expect(dateTimeSchema.parse('2026-11-20T10:00:30+09:00').toISOString()).toBe(
      '2026-11-20T01:00:30.000Z',
    );
    expect(dateTimeSchema.parse('2026-11-20T01:00Z').toISOString()).toBe(
      '2026-11-20T01:00:00.000Z',
    );
    expect(dateTimeSchema.parse('2026-11-20T01:00:00.123Z').toISOString()).toBe(
      '2026-11-20T01:00:00.123Z',
    );
  });

  it('オフセットなし・暦にない日時・範囲外は失敗する', () => {
    expect(failures(dateTimeSchema, '2026-11-20T10:00:00')).toEqual([':INVALID_FORMAT']);
    expect(failures(dateTimeSchema, '2026-02-30T10:00:00Z')).toEqual([':INVALID_FORMAT']);
    expect(failures(dateTimeSchema, '2026-11-20T24:00:00Z')).toEqual([':INVALID_FORMAT']);
    expect(failures(dateTimeSchema, '1999-12-31T00:00:00+09:00')).toEqual([':OUT_OF_RANGE']);
    expect(failures(dateTimeSchema, '2100-01-01T00:00:00+09:00')).toEqual([':OUT_OF_RANGE']);
  });
});

describe('お知らせの入力', () => {
  const base = {
    body: '本文',
    displayFrom: '2026-11-14T09:00:00+09:00',
    displayUntil: '2026-11-21T09:00:00+09:00',
  };

  it('本文は改行可で1000文字まで（1001文字・空は失敗）', () => {
    expect(createNoticeRequestSchema.parse({ ...base, body: 'a\nb' }).body).toBe('a\nb');
    expect(createNoticeRequestSchema.parse({ ...base, body: 'あ'.repeat(1000) })).toBeTruthy();
    expect(failures(createNoticeRequestSchema, { ...base, body: 'あ'.repeat(1001) })).toEqual([
      'body:TOO_LONG',
    ]);
    expect(failures(createNoticeRequestSchema, { ...base, body: ' ' })).toEqual(['body:REQUIRED']);
  });

  it('表示期間は必須。停止予定は任意（null 可）。日時は Date になる', () => {
    expect(failures(createNoticeRequestSchema, { body: 'x' })).toEqual([
      'displayFrom:REQUIRED',
      'displayUntil:REQUIRED',
    ]);
    const r = createNoticeRequestSchema.parse({
      ...base,
      maintenanceStart: null,
      maintenanceEnd: null,
    });
    expect(r.displayFrom).toBeInstanceOf(Date);
    expect(r.maintenanceStart).toBeNull();
    expect(updateNoticeRequestSchema.parse({ version: 1 })).toEqual({ version: 1 });
    expect(failures(updateNoticeRequestSchema, { body: 'x' })).toEqual(['version:REQUIRED']);
  });

  it('noticeOrderIssues：表示期間は 開始 < 終了、停止予定は両方あるか両方ない・開始 < 終了', () => {
    const d = (s: string) => new Date(s);
    const from = d('2026-11-14T00:00:00Z');
    const until = d('2026-11-21T00:00:00Z');
    expect(
      noticeOrderIssues({
        displayFrom: from,
        displayUntil: until,
        maintenanceStart: null,
        maintenanceEnd: null,
      }),
    ).toEqual([]);
    expect(
      noticeOrderIssues({
        displayFrom: from,
        displayUntil: from,
        maintenanceStart: null,
        maintenanceEnd: null,
      }),
    ).toEqual([{ field: 'displayUntil', code: 'DATETIME_ORDER' }]);
    expect(
      noticeOrderIssues({
        displayFrom: from,
        displayUntil: until,
        maintenanceStart: from,
        maintenanceEnd: null,
      }),
    ).toEqual([{ field: 'maintenanceEnd', code: 'REQUIRED' }]);
    expect(
      noticeOrderIssues({
        displayFrom: from,
        displayUntil: until,
        maintenanceStart: null,
        maintenanceEnd: until,
      }),
    ).toEqual([{ field: 'maintenanceStart', code: 'REQUIRED' }]);
    expect(
      noticeOrderIssues({
        displayFrom: from,
        displayUntil: until,
        maintenanceStart: until,
        maintenanceEnd: from,
      }),
    ).toEqual([{ field: 'maintenanceEnd', code: 'DATETIME_ORDER' }]);
    expect(
      noticeOrderIssues({
        displayFrom: from,
        displayUntil: until,
        maintenanceStart: from,
        maintenanceEnd: from,
      }),
    ).toEqual([{ field: 'maintenanceEnd', code: 'DATETIME_ORDER' }]);
  });

  it('一覧のクエリ：limit 既定50・1〜200、offset 0以上', () => {
    expect(listNoticesQuerySchema.parse({})).toEqual({ limit: 50, offset: 0 });
    expect(listNoticesQuerySchema.parse({ limit: '200', offset: '10' })).toEqual({
      limit: 200,
      offset: 10,
    });
    expect(failures(listNoticesQuerySchema, { limit: '201' })).toEqual(['limit:OUT_OF_RANGE']);
    expect(failures(listNoticesQuerySchema, { limit: '0' })).toEqual(['limit:OUT_OF_RANGE']);
    expect(failures(listNoticesQuerySchema, { offset: '-1' })).toEqual(['offset:INVALID_FORMAT']);
  });
});

describe('一括保存（#65・#66。RV2-002）', () => {
  const ID = '11111111-1111-4111-8111-111111111111';

  it('既存の行は id と version、新しい行はどちらもなし。片方だけは REQUIRED', () => {
    const ok = bulkStatusesRequestSchema.parse({
      baseCursor: 1,
      items: [
        { id: ID, version: 3, name: '未対応', isDone: false },
        { name: '新規', isDone: true },
      ],
    });
    expect(ok.items[1]).toEqual({ name: '新規', isDone: true });
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ id: ID, name: 'x', isDone: false }],
      }),
    ).toEqual(['items[0].version:REQUIRED']);
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ version: 1, name: 'x', isDone: false }],
      }),
    ).toEqual(['items[0].id:REQUIRED']);
  });

  it('状態の isDone は必須（省略は REQUIRED、型違いは INVALID_TYPE。RV2-017(c)）', () => {
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ name: 'ok', isDone: false }, { name: 'x' }],
      }),
    ).toEqual(['items[1].isDone:REQUIRED']);
    expect(
      failures(bulkStatusesRequestSchema, { baseCursor: 1, items: [{ name: 'x', isDone: 'yes' }] }),
    ).toEqual(['items[0].isDone:INVALID_TYPE']);
  });

  it('baseCursor は 0 以上の整数が必須', () => {
    expect(failures(bulkStatusesRequestSchema, { items: [] })).toEqual(['baseCursor:REQUIRED']);

    expect(failures(bulkCategoriesRequestSchema, { baseCursor: -1, items: [] })).toEqual([
      'baseCursor:OUT_OF_RANGE',
    ]);

    expect(failures(bulkCategoriesRequestSchema, { baseCursor: 0, items: [] })).toBeNull();
  });

  it('名前・型・未知の項目・行数の上限を検査する', () => {
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ name: 'あ'.repeat(31), isDone: false }],
      }),
    ).toEqual(['items[0].name:TOO_LONG']);
    expect(
      failures(bulkCategoriesRequestSchema, { baseCursor: 1, items: [{ name: 'あ'.repeat(51) }] }),
    ).toEqual(['items[0].name:TOO_LONG']);
    expect(
      failures(bulkCategoriesRequestSchema, {
        baseCursor: 1,
        items: [{ name: 'a', isDone: true }],
      }),
    ).toEqual(['items[0].isDone:UNKNOWN_FIELD']);
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ id: 'x', version: 1, name: 'a', isDone: false }],
      }),
    ).toEqual(['items[0].id:INVALID_FORMAT']);
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ id: ID, version: 0, name: 'a', isDone: false }],
      }),
    ).toEqual(['items[0].version:OUT_OF_RANGE']);
    expect(failures(bulkStatusesRequestSchema, {})).toEqual([
      'baseCursor:REQUIRED',
      'items:REQUIRED',
    ]);
    expect(failures(bulkStatusesRequestSchema, { baseCursor: 1, items: 'x' })).toEqual([
      'items:INVALID_TYPE',
    ]);
    const many = Array.from({ length: BULK_SETTINGS_MAX_ITEMS + 1 }, () => ({ name: 'a' }));
    expect(failures(bulkCategoriesRequestSchema, { baseCursor: 1, items: many })).toEqual([
      'items:TOO_LONG',
    ]);
  });

  it('名前に不可視・双方向の制御文字は使えない（SEC-069）', () => {
    expect(
      failures(bulkStatusesRequestSchema, {
        baseCursor: 1,
        items: [{ name: 'a\u202Eb', isDone: false }],
      }),
    ).toEqual(['items[0].name:INVALID_FORMAT']);
  });
});

describe('お知らせの今すぐ終了（endNow。SEC-071）', () => {
  it('endNow: true だけ（または本文と併用）は通る', () => {
    expect(updateNoticeRequestSchema.parse({ version: 1, endNow: true })).toEqual({
      version: 1,
      endNow: true,
    });
    expect(updateNoticeRequestSchema.parse({ version: 1, endNow: true, body: '本文' }).body).toBe(
      '本文',
    );
  });

  it('false・真偽以外は INVALID_FORMAT', () => {
    expect(failures(updateNoticeRequestSchema, { version: 1, endNow: false })).toEqual([
      'endNow:INVALID_FORMAT',
    ]);
    expect(failures(updateNoticeRequestSchema, { version: 1, endNow: 'true' })).toEqual([
      'endNow:INVALID_FORMAT',
    ]);
  });

  it('日時の項目とは併用できない', () => {
    const t = '2026-12-01T10:00:00+09:00';
    expect(
      failures(updateNoticeRequestSchema, { version: 1, endNow: true, displayUntil: t }),
    ).toEqual(['endNow:INVALID_FORMAT']);
    expect(
      failures(updateNoticeRequestSchema, {
        version: 1,
        endNow: true,
        displayFrom: t,
        maintenanceStart: null,
      }),
    ).toEqual(['endNow:INVALID_FORMAT', 'endNow:INVALID_FORMAT']);
    // endNow なしなら日時だけの更新は従来どおり
    expect(updateNoticeRequestSchema.parse({ version: 1, displayUntil: t }).endNow).toBeUndefined();
  });
});

describe('お知らせの本文の不可視文字（SEC-069）', () => {
  it('U+202A〜202E・2066〜2069・2028・2029 は INVALID_FORMAT、改行と通常の文字は通る', () => {
    for (const ch of ['\u202E', '\u202A', '\u2066', '\u2069', '\u2028', '\u2029']) {
      expect(
        failures(createNoticeRequestSchema, {
          body: `a${ch}b`,
          displayFrom: '2026-12-01T10:00:00+09:00',
          displayUntil: '2026-12-02T10:00:00+09:00',
        }),
      ).toEqual(['body:INVALID_FORMAT']);
    }
    expect(
      createNoticeRequestSchema.parse({
        body: '一行目\n二行目\u200B',
        displayFrom: '2026-12-01T10:00:00+09:00',
        displayUntil: '2026-12-02T10:00:00+09:00',
      }).body,
    ).toBe('一行目\n二行目\u200B');
  });
});
