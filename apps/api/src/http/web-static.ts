/**
 * 画面（apps/web の dist）の配信（RV6-004・SEC-115・DES-028・DES-023。ADR-001：画面と API は同一オリジン）。
 *
 * 環境変数 WEB_DIST_DIR（config.webDistDir）で dist のフォルダを指定したときだけ有効（未設定なら何もしない。
 * 開発は Vite の開発サーバーが画面を配る）。
 *  - 起動時に dist の一覧を取り、そのファイルだけを GET・HEAD で配る（wildcard: false。起動後に増えたファイルは配らない）。
 *    ドットで始まるファイル・ソースマップ（*.map）は配らない。
 *  - キャッシュ（DES-028）：index.html とそのほかの非ハッシュのファイルは `no-cache`（毎回、変更の有無を確かめる＝版の入れ替えが
 *    すぐ効く）。`assets/` の下のハッシュ付きのファイル（Vite の `name-<hash>.ext`）は 1 年・immutable。
 *  - SPA のフォールバック：/api 以外の GET・HEAD で HTML を求める（Accept に text/html）未知のパスは、index.html を 200 で返す
 *    （画面のルーターが解決する）。HTML を求めない未知のパス（欠けた資産・API クライアント）は、従来どおり 404 の問題詳細。
 *  - セキュリティヘッダー（CSP・HSTS・XFO など）は、app.ts の onRequest で全応答に付く。HTML・資産の応答にも同じ値が付く。
 *
 * 圧縮（gzip・br）は、この層ではしない（依存を足さない方針。基盤の層〔CloudFront など〕か、別途の判断。実装メモ 5.12）。
 */
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { routePathOf } from './route-path.js';

const INDEX = 'index.html';
const IMMUTABLE = 'public, max-age=31536000, immutable';
const NO_CACHE = 'no-cache';
/** Vite の資産名（`name-<8文字以上のハッシュ>.ext`）。内容が変わると名前が変わるので、長期キャッシュしてよい。 */
const HASHED_ASSET = /^assets\/(?:.+\/)?[^/]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

/** 配信するファイルの Cache-Control（dist からの相対パスで決める）。 */
export function cacheControlFor(relativePath: string): string {
  const rel = relativePath.split(path.sep).join('/');
  return HASHED_ASSET.test(rel) ? IMMUTABLE : NO_CACHE;
}

/** HTML を求めている GET・HEAD で、API でないパスか（SPA のフォールバックの対象）。 */
export function wantsSpaFallback(
  req: Pick<FastifyRequest, 'method' | 'headers' | 'url' | 'routeOptions'>,
): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const p = routePathOf(req);
  if (p === '/api' || p.startsWith('/api/')) return false;
  return (req.headers.accept ?? '').includes('text/html');
}

export interface WebStatic {
  /** 対象なら index.html を返して true。対象でなければ何もせず false（呼び出し側が 404 にする）。 */
  fallback(req: FastifyRequest, reply: FastifyReply): Promise<boolean>;
}

/** dist を配信するルートを登録する。dist か index.html がなければ、起動時に例外（設定の誤りに気づく）。 */
export function registerWebStatic(app: FastifyInstance, distDir: string): WebStatic {
  const root = path.resolve(distDir);
  if (!existsSync(root) || !statSync(root).isDirectory() || !existsSync(path.join(root, INDEX))) {
    throw new Error('WEB_DIST_DIR に index.html を含む dist のフォルダを指定してください');
  }
  void app.register(fastifyStatic, {
    root,
    wildcard: false,
    index: INDEX,
    dotfiles: 'ignore',
    globIgnore: ['**/*.map'],
    // Cache-Control は setHeaders で決める。
    cacheControl: false,
    setHeaders(reply, filePath) {
      void reply.header('cache-control', cacheControlFor(path.relative(root, filePath)));
    },
  });

  return {
    async fallback(req, reply) {
      if (!wantsSpaFallback(req)) return false;
      void reply.code(200).type('text/html; charset=utf-8');
      await reply.sendFile(INDEX);
      return true;
    },
  };
}
