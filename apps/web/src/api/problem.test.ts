import { describe, expect, it } from 'vitest';
import { problemResponse } from '../test/helpers';
import { ApiError, networkError, parseErrorResponse } from './problem';

describe('parseErrorResponse（RFC 9457 + code）', () => {
  it('problem+json を ApiError に変換する（項目別エラー・要求 ID）', async () => {
    const res = problemResponse(400, 'VALIDATION_FAILED', {
      detail: '2 件の項目を確認してください。',
      requestId: 'req-1',
      errors: [
        {
          field: 'plannedEndDate',
          code: 'DATE_ORDER',
          message: '予定終了日は予定開始日以後にしてください',
        },
      ],
    });
    const error = await parseErrorResponse(res);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.requestId).toBe('req-1');
    expect(error.errors).toHaveLength(1);
    expect(error.errors[0]?.field).toBe('plannedEndDate');
  });

  it('409 VERSION_CONFLICT の conflict を保持する', async () => {
    const conflict = {
      resource: 'task',
      id: 't1',
      deleted: false,
      currentVersion: 6,
      lastUpdatedBy: { id: 'u2', displayName: '佐藤' },
      lastUpdatedAt: '2026-11-14T10:23:05+09:00',
      current: {},
    };
    const error = await parseErrorResponse(problemResponse(409, 'VERSION_CONFLICT', { conflict }));
    expect(error.code).toBe('VERSION_CONFLICT');
    expect(error.conflict?.lastUpdatedBy?.displayName).toBe('佐藤');
  });

  it('Retry-After を読む', async () => {
    const error = await parseErrorResponse(
      problemResponse(429, 'RATE_LIMITED', {}, { 'Retry-After': '30' }),
    );
    expect(error.retryAfterSeconds).toBe(30);
  });

  it('body に requestId がなければ X-Request-Id ヘッダーを使う', async () => {
    const error = await parseErrorResponse(
      problemResponse(500, 'INTERNAL_ERROR', {}, { 'X-Request-Id': 'hdr-9' }),
    );
    expect(error.requestId).toBe('hdr-9');
  });

  it('problem+json でない応答（HTML）は状態コードから代替を作り、本文を利用しない', async () => {
    const res = new Response('<html><body>502 Bad Gateway: internal-host</body></html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    });
    const error = await parseErrorResponse(res);
    expect(error.code).toBe('INTERNAL_ERROR');
    expect(error.title).not.toContain('internal-host');
    expect(error.detail).toBeUndefined();
  });

  it('JSON と宣言されても壊れた本文なら代替に落ちる', async () => {
    const res = new Response('{not json', {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
    const error = await parseErrorResponse(res);
    expect(error.code).toBe('MAINTENANCE');
  });

  it('code のない JSON は problem として扱わない', async () => {
    const res = new Response(JSON.stringify({ message: 'x' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
    expect((await parseErrorResponse(res)).code).toBe('NOT_FOUND');
  });

  it('通信失敗は NETWORK_ERROR', () => {
    const error = networkError();
    expect(error.isNetworkError).toBe(true);
    expect(error.status).toBe(0);
  });
});

describe('CSV_VALIDATION_FAILED の拡張（RV5-001）', () => {
  it('errorCount・errorsTruncated を読む。型の違う値は無視する', async () => {
    const ok = await parseErrorResponse(
      new Response(
        JSON.stringify({
          type: 't',
          title: 'x',
          status: 400,
          code: 'CSV_VALIDATION_FAILED',
          errors: [],
          errorCount: 12000,
          errorsTruncated: true,
        }),
        { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
      ),
    );
    expect(ok.errorCount).toBe(12000);
    expect(ok.errorsTruncated).toBe(true);
    const bad = await parseErrorResponse(
      new Response(
        JSON.stringify({
          type: 't',
          title: 'x',
          status: 400,
          code: 'CSV_VALIDATION_FAILED',
          errorCount: '3',
          errorsTruncated: 'yes',
        }),
        { status: 400, headers: { 'Content-Type': 'application/problem+json' } },
      ),
    );
    expect(bad.errorCount).toBeUndefined();
    expect(bad.errorsTruncated).toBeUndefined();
  });
});
