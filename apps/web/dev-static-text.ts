import type { Connect, ViteDevServer } from 'vite';

/**
 * 開発サーバーで、静的な文字の資源（`purpose.txt`・`third-party-notices.txt`）を返すミドルウェア。
 * ビルドでは dist に出る（API が配る）ので、開発サーバーでも同じ URL・同じヘッダーで読めるようにする。
 * GET と HEAD だけに答える。ヘッダーは本番と同じ（text/plain; charset=utf-8・nosniff・no-cache）。
 */
export function staticTextMiddleware(
  urlPath: string,
  body: () => string,
): Connect.NextHandleFunction {
  return (req, res, next) => {
    const pathname = (req.url ?? '').split('?')[0];
    if ((req.method !== 'GET' && req.method !== 'HEAD') || pathname !== urlPath) {
      next();
      return;
    }
    const text = body();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Length', Buffer.byteLength(text));
    res.end(req.method === 'HEAD' ? undefined : text);
  };
}

/** `server.config.base`（例：`/`）の下のファイル名の URL パス */
export function devUrlPath(server: Pick<ViteDevServer, 'config'>, fileName: string): string {
  const base = server.config.base.endsWith('/') ? server.config.base : `${server.config.base}/`;
  return `${base}${fileName}`;
}
