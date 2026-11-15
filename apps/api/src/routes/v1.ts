import type { FastifyPluginCallback } from 'fastify';
import { registerAuthGuard } from '../auth/guard.js';
import type { AuthServices } from '../auth/services.js';
import { registerAuthRoutes } from './auth.js';
import { registerUserRoutes } from './users.js';

export interface V1Options {
  /** DB を使う部品。渡さなければ（DB なしの試験）ルートを登録しない。 */
  services?: AuthServices;
}

/**
 * /api/v1 配下のルートの入口。認証・認可のガード（回数制限・セッション・状態・CSRF・権限）は、
 * このプラグインの中の全ルートの前に通る（登録した範囲だけ。未登録のパスは 404）。
 * 認証（DES-054）・ユーザー管理（DES-055）を登録する。後続のインクリメントのルートもここに足す。
 */
export const registerV1Routes: FastifyPluginCallback<V1Options> = (app, opts, done) => {
  const services = opts.services;
  if (services !== undefined) {
    registerAuthGuard(app, services);
    registerAuthRoutes(app, services);
    registerUserRoutes(app, services);
  }
  done();
};
