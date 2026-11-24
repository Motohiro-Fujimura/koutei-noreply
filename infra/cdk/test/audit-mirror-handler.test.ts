import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// [TC-C03] 監査ログの写し：ハンドラー（SEC-012）。AWS SDK は差し替える（AWS に接続しない）。
const sent: { type: string; input: Record<string, unknown> }[] = [];
let createError: Error | null = null;
const awsError = (name: string): Error => Object.assign(new Error(name), { name });

vi.mock('@aws-sdk/client-cloudwatch-logs', () => ({
  CloudWatchLogsClient: class {
    send(cmd: { type: string; input: Record<string, unknown> }): Promise<object> {
      sent.push(cmd);
      if (cmd.type === 'create' && createError) return Promise.reject(createError);
      return Promise.resolve({});
    }
  },
  CreateLogStreamCommand: class {
    type = 'create';
    constructor(public input: Record<string, unknown>) {}
  },
  PutLogEventsCommand: class {
    type = 'put';
    constructor(public input: Record<string, unknown>) {}
  },
}));

const { handler } = await import('../lambda/audit-mirror/index.mjs');

function eventOf(payload: unknown) {
  return { awslogs: { data: gzipSync(Buffer.from(JSON.stringify(payload))).toString('base64') } };
}
const audit = (timestamp: number, n = 0) => ({
  id: String(n),
  timestamp,
  message: JSON.stringify({ audit: { action: `a${n}` } }),
});

describe('監査ログの写し：handler（SEC-012）', () => {
  beforeEach(() => {
    sent.length = 0;
    createError = null;
    vi.stubEnv('AUDIT_LOG_GROUP', 'audit-group');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('[TC-C03a] DATA_MESSAGE 以外（接続確認など）は何も書かない', async () => {
    const r = await handler(eventOf({ messageType: 'CONTROL_MESSAGE', logEvents: [audit(1)] }));
    expect(r).toEqual({ copied: 0 });
    expect(sent).toHaveLength(0);
  });

  it('[TC-C03b] 写す行が無ければ SDK を呼ばない', async () => {
    const r = await handler(
      eventOf({
        messageType: 'DATA_MESSAGE',
        logEvents: [{ timestamp: 1, message: JSON.stringify({ msg: 'x' }) }],
      }),
    );
    expect(r).toEqual({ copied: 0 });
    expect(sent).toHaveLength(0);
  });

  it('[TC-C03c] 日をまたぐ行は日ごとのストリームへ。ストリーム作成の後に書く', async () => {
    const d1 = Date.UTC(2026, 10, 18, 23, 59, 59);
    const d2 = Date.UTC(2026, 10, 19, 0, 0, 1);
    const r = await handler(
      eventOf({ messageType: 'DATA_MESSAGE', logEvents: [audit(d2, 2), audit(d1, 1)] }),
    );
    expect(r).toEqual({ copied: 2 });
    expect(sent.map((s) => `${s.type}:${String(s.input.logStreamName)}`)).toEqual([
      'create:audit-2026-11-18',
      'put:audit-2026-11-18',
      'create:audit-2026-11-19',
      'put:audit-2026-11-19',
    ]);
    expect(sent.every((s) => s.input.logGroupName === 'audit-group')).toBe(true);
  });

  it('[TC-C03d] 500 行を超えると 500 行ずつに分けて書く（境界：500・501）', async () => {
    const t = Date.UTC(2026, 10, 18, 1);
    const mk = (n: number) => Array.from({ length: n }, (_, i) => audit(t + i, i));
    await handler(eventOf({ messageType: 'DATA_MESSAGE', logEvents: mk(500) }));
    expect(sent.filter((s) => s.type === 'put')).toHaveLength(1);
    sent.length = 0;
    await handler(eventOf({ messageType: 'DATA_MESSAGE', logEvents: mk(501) }));
    const puts = sent.filter((s) => s.type === 'put');
    expect(puts.map((p) => (p.input.logEvents as unknown[]).length)).toEqual([500, 1]);
  });

  it('[TC-C03e] ストリームが既にある場合は続けて書く。それ以外の失敗は投げ直す', async () => {
    createError = awsError('ResourceAlreadyExistsException');
    const ok = await handler(eventOf({ messageType: 'DATA_MESSAGE', logEvents: [audit(1000)] }));
    expect(ok).toEqual({ copied: 1 });
    expect(sent.some((s) => s.type === 'put')).toBe(true);

    sent.length = 0;
    createError = awsError('AccessDeniedException');
    await expect(
      handler(eventOf({ messageType: 'DATA_MESSAGE', logEvents: [audit(1000)] })),
    ).rejects.toMatchObject({ name: 'AccessDeniedException' });
    expect(sent.some((s) => s.type === 'put')).toBe(false);
  });
});
