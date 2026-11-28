import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { messages } from './src/messages';
import { PURPOSE_TEXT, PURPOSE_TITLE, renderPurposeFile } from './src/messages/purpose';
import { PURPOSE_FILE_NAME, purposeTxtPlugin } from './purpose-txt';
import { staticTextMiddleware } from './dev-static-text';

const DESIGN_TEXT =
  'このシステムは、プロジェクトの工程とタスクを管理するために使います。ログインID・表示名と、操作の記録（変更履歴・監査ログ）を保有します。詳しくは管理者にお問い合わせください。';

describe('purpose.txt（RV7-025。設計 5.1.1・7.1.2）', () => {
  it('画面内の文と同じ定数から作る（見出し・空行・本文。LF・末尾の改行 1 つ）', () => {
    expect(messages.auth.login.purpose).toBe(PURPOSE_TEXT);
    expect(messages.auth.login.purposeTitle).toBe(PURPOSE_TITLE);
    const file = renderPurposeFile();
    expect(file).toBe(`このシステムの利用目的\n\n${DESIGN_TEXT}\n`);
    expect(file).not.toContain('\r');
  });

  it('ビルドのプラグインが purpose.txt を 1 つ出す', () => {
    const emitted: { fileName: string; source: string }[] = [];
    const plugin = purposeTxtPlugin();
    const hook = plugin.generateBundle as (this: unknown) => void;
    hook.call({ emitFile: (f: { fileName: string; source: string }) => emitted.push(f) });
    expect(emitted).toEqual([
      { type: 'asset', fileName: PURPOSE_FILE_NAME, source: renderPurposeFile() },
    ]);
    expect(PURPOSE_FILE_NAME).toBe('purpose.txt');
  });

  it('ビルドのときだけ generateBundle が動く（apply: build は付けず、開発サーバー用の configureServer を持つ）', () => {
    const plugin = purposeTxtPlugin();
    expect(plugin.apply).toBeUndefined();
    expect(plugin.configureServer).toBeTypeOf('function');
  });
});

/** 開発サーバーの中継（RVF-002）：configureServer が登録するミドルウェアを取り出して動かす */
function devMiddleware(base = '/') {
  const use = vi.fn();
  const hook = purposeTxtPlugin().configureServer as unknown as (server: unknown) => void;
  hook({ middlewares: { use }, config: { base } });
  return use.mock.calls[0]?.[0] as (
    req: Partial<IncomingMessage>,
    res: ServerResponse,
    next: () => void,
  ) => void;
}

function fakeRes() {
  const headers: Record<string, string | number> = {};
  const res = {
    statusCode: 0,
    setHeader: (k: string, v: string | number) => {
      headers[k.toLowerCase()] = v;
    },
    end: vi.fn(),
  };
  return { res: res as unknown as ServerResponse & { end: ReturnType<typeof vi.fn> }, headers };
}

describe('開発サーバーの purpose.txt（RVF-002）', () => {
  it('GET：本文を text/plain; charset=utf-8・nosniff・no-cache で返す', () => {
    const mw = devMiddleware();
    const { res, headers } = fakeRes();
    const next = vi.fn();
    mw({ method: 'GET', url: '/purpose.txt?x=1' }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['cache-control']).toBe('no-cache');
    expect(res.end).toHaveBeenCalledWith(renderPurposeFile());
  });

  it('HEAD：ヘッダーだけで本文は返さない', () => {
    const { res, headers } = fakeRes();
    devMiddleware()({ method: 'HEAD', url: '/purpose.txt' }, res, vi.fn());
    expect(res.statusCode).toBe(200);
    expect(headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(res.end).toHaveBeenCalledWith(undefined);
  });

  it('base が付いても読める。ほかの URL・メソッドは次へ回す', () => {
    const mw = devMiddleware('/app/');
    const ok = fakeRes();
    mw({ method: 'GET', url: '/app/purpose.txt' }, ok.res, vi.fn());
    expect(ok.res.statusCode).toBe(200);
    for (const req of [
      { method: 'GET', url: '/purpose.txt' },
      { method: 'GET', url: '/app/other.txt' },
      { method: 'POST', url: '/app/purpose.txt' },
    ]) {
      const { res } = fakeRes();
      const next = vi.fn();
      mw(req, res, next);
      expect(next).toHaveBeenCalledOnce();
      expect(res.end).not.toHaveBeenCalled();
    }
  });

  it('ミドルウェアは文字列の本文を直接返せる（共通の部品）', () => {
    const mw = staticTextMiddleware('/x.txt', () => 'あ');
    const { res, headers } = fakeRes();
    mw({ method: 'GET', url: '/x.txt' } as IncomingMessage, res, vi.fn());
    expect(headers['content-length']).toBe(3);
  });
});
