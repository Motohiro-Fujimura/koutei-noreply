import { describe, expect, it } from 'vitest';
import { POLL_INTERVAL_MS } from '../shared';
import { ApiError } from './problem';
import * as queryClientModule from './queryClient';
import { createQueryClient, shouldRetry } from './queryClient';

const err = (status: number) => new ApiError({ status, code: 'X', title: 't' });

describe('TanStack Query の既定', () => {
  it('4xx は再試行しない。通信断・5xx は1回だけ', () => {
    expect(shouldRetry(0, err(404))).toBe(false);
    expect(shouldRetry(0, err(409))).toBe(false);
    expect(shouldRetry(0, err(500))).toBe(true);
    expect(shouldRetry(1, err(500))).toBe(false);
    expect(shouldRetry(0, new Error('x'))).toBe(true);
  });

  it('更新系は自動再送しない', () => {
    expect(createQueryClient().getDefaultOptions().mutations?.retry).toBe(false);
  });

  it('定期の取り直しは useSyncPoll だけが持つ（20 秒間隔。SEC-096 ②：印のない共通オプションを残さない）', () => {
    expect(POLL_INTERVAL_MS).toBe(20_000);
    expect(Object.keys(queryClientModule)).not.toContain('pollingOptions');
  });
});
