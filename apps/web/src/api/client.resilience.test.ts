import { afterEach, describe, expect, it, vi } from 'vitest';
import { problemResponse } from '../test/helpers';
import { apiFetch, onUnauthenticated } from './client';
import { getCsrfToken, setCsrfToken } from './csrf';
import { ApiError } from './problem';

afterEach(() => {
  vi.unstubAllGlobals();
  setCsrfToken(null);
  onUnauthenticated(null);
});

describe('RV0-020：CSRF の再送前のセッション確認が 401', () => {
  it('未認証の処理を呼び、CSRF トークンを捨てる', async () => {
    setCsrfToken('old');
    const handler = vi.fn();
    onUnauthenticated(handler);
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input).endsWith('/auth/session')
            ? problemResponse(401, 'UNAUTHENTICATED')
            : problemResponse(403, 'CSRF_TOKEN_INVALID'),
        ),
      ),
    );
    await expect(apiFetch('/tasks', { method: 'POST', body: {} })).rejects.toMatchObject({
      status: 401,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(getCsrfToken()).toBeNull();
  });
});

describe('RV0-023：成功なのに JSON でない応答', () => {
  it('ApiError（UNKNOWN_ERROR）に包み、本文を使わない', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('<html>proxy page: internal-host</html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          }),
        ),
      ),
    );
    const error = await apiFetch('/tasks').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('UNKNOWN_ERROR');
    expect((error as ApiError).title).not.toContain('internal-host');
  });
});
