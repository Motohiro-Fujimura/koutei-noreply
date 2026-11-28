import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { thirdPartyNoticesPlugin } from './third-party-notices.js';

/** 開発サーバーの third-party-notices.txt（RVF-009・014）：手書きの前書き＋注記の 1 行だけを返す */
const tmp = mkdtempSync(path.join(os.tmpdir(), 'notices-dev-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const HEADER = '# Header for the dev server\n\nNot included: nothing.\n';

function run(method: string, url: string) {
  const headerFile = path.join(tmp, 'HEADER.md');
  writeFileSync(headerFile, HEADER);
  const use = vi.fn();
  const hook = thirdPartyNoticesPlugin({ headerFile }).configureServer as unknown as (
    server: unknown,
  ) => void;
  hook({ middlewares: { use }, config: { base: '/' } });
  const mw = use.mock.calls[0]?.[0] as (
    req: Partial<IncomingMessage>,
    res: ServerResponse,
    next: () => void,
  ) => void;
  const headers: Record<string, string | number> = {};
  const res = {
    statusCode: 0,
    setHeader: (k: string, v: string | number) => {
      headers[k.toLowerCase()] = v;
    },
    end: vi.fn(),
  };
  const next = vi.fn();
  mw({ method, url }, res as unknown as ServerResponse, next);
  return { res, headers, next };
}

describe('開発サーバーの third-party-notices.txt', () => {
  it('200・text/plain で、前書きで始まり、注記の 1 行で終わる', () => {
    const { res, headers, next } = run('GET', '/third-party-notices.txt');
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(headers['x-content-type-options']).toBe('nosniff');
    const body = String(res.end.mock.calls[0]?.[0]);
    expect(body.startsWith(HEADER)).toBe(true);
    expect(
      body.endsWith('（開発サーバーでは、ビルドで生成する依存パッケージの一覧は含まれません。）\n'),
    ).toBe(true);
    expect(body.trimEnd().split('\n').at(-1)).toContain('開発サーバー');
  });

  it('ほかの URL は次へ回す', () => {
    const { next, res } = run('GET', '/other.txt');
    expect(next).toHaveBeenCalledOnce();
    expect(res.end).not.toHaveBeenCalled();
  });
});
