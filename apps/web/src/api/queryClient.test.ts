import { describe, expect, it } from 'vitest';
import { POLL_INTERVAL_MS } from '../shared';
import { ApiError } from './problem';
import { createQueryClient, pollingOptions, shouldRetry } from './queryClient';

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

  it('ポーリングは 20 秒間隔、失敗が続くと延ばし、裏のタブでは止める', () => {
    expect(POLL_INTERVAL_MS).toBe(20_000);
    expect(pollingOptions.refetchInterval({ state: { fetchFailureCount: 0 } })).toBe(20_000);
    expect(pollingOptions.refetchInterval({ state: { fetchFailureCount: 1 } })).toBe(40_000);
    expect(pollingOptions.refetchInterval({ state: { fetchFailureCount: 5 } })).toBe(60_000);
    expect(pollingOptions.refetchIntervalInBackground).toBe(false);
    expect(pollingOptions.refetchOnWindowFocus).toBe(true);
  });
});
