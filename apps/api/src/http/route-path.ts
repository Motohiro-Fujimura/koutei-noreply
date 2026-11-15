/**
 * 要求の「実際に当たるルート」のパス（SEC-052）。
 *
 * ルーター（find-my-way）はパスをパーセントデコードしてから照合するため、生の `req.url` で
 * `/api/v1/auth/login` かどうかを見ると、`/api/v1/auth/%6Cogin` のようなエンコードで判定を外せる。
 * 回数制限の種別・保守モード・`no-store` の付与は、ルーティングの後に、ここの値で決める。
 *  - ルートが見つかったとき：登録したルートのパターン（例：`/api/v1/users/:id`）。
 *  - 見つからないとき（404）：デコードしたパス。デコードできない（不正なエンコード）ときは、安全側に倒すため
 *    API のパスとして扱う（呼び出し側が `isApiPath` で判定する）。
 */
import type { FastifyRequest } from 'fastify';

const UNDECODABLE = '/api/(undecodable)';

export function decodedPathOf(url: string): string {
  const q = url.indexOf('?');
  const raw = q < 0 ? url : url.slice(0, q);
  try {
    return decodeURIComponent(raw);
  } catch {
    return UNDECODABLE;
  }
}

export function routePathOf(req: Pick<FastifyRequest, 'url' | 'routeOptions'>): string {
  return req.routeOptions.url ?? decodedPathOf(req.url);
}
