import { describe, expect, it } from 'vitest';
import { streamNameFor, transform } from '../lambda/audit-mirror/index.mjs';

const line = (obj: unknown, timestamp: number) => ({ timestamp, message: JSON.stringify(obj) });

describe('監査ログの写し（SEC-012）', () => {
  it('audit を持つ構造化ログの行だけを写す。通常のログ・構造化でない行は写さない', () => {
    const out = transform({
      logEvents: [
        line({ level: 30, msg: 'request completed' }, 3),
        line({ audit: { action: 'auth.login', result: 'success' }, msg: 'audit' }, 2),
        { timestamp: 1, message: 'not json at all' },
        line({ audit: null }, 4),
        line({ securityEvent: 'admin_event' }, 5),
      ],
    });
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0]?.message ?? '{}').audit.action).toBe('auth.login');
  });

  it('時刻の昇順で返し、行の内容はそのまま（改変しない）', () => {
    const a = line({ audit: { action: 'a' } }, 20);
    const b = line({ audit: { action: 'b' } }, 10);
    expect(transform({ logEvents: [a, b] })).toEqual([b, a]);
  });

  it('空のイベントでも落ちない', () => {
    expect(transform({})).toEqual([]);
    expect(transform({ logEvents: [] })).toEqual([]);
  });

  it('ログストリームは UTC の日付ごと', () => {
    expect(streamNameFor(Date.UTC(2026, 10, 18, 23, 59, 59))).toBe('audit-2026-11-18');
    expect(streamNameFor(Date.UTC(2026, 10, 19, 0, 0, 0))).toBe('audit-2026-11-19');
  });
});
