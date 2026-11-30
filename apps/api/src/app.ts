import { randomUUID } from 'node:crypto';
import Fastify, {
  type FastifyBaseLogger,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify';
import type { Logger } from 'pino';
import { PROBLEM_CONTENT_TYPE } from '@app/shared';
import type { Config } from './config.js';
import { AppError } from './http/app-error.js';
import { pathOnly } from './logger.js';
import { routePathOf } from './http/route-path.js';
import { toProblem } from './http/problem.js';
import { securityHeaders } from './http/security-headers.js';
import { registerWebStatic } from './http/web-static.js';
import { logSecurityEvent } from './auth/security-log.js';
import type { AuthServices } from './auth/services.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerV1Routes } from './routes/v1.js';

export interface AppDeps {
  config: Config;
  logger: Logger;
  /** DB に接続できるか確かめる。できなければ例外を投げる（/healthz 用）。 */
  checkDb: () => Promise<void>;
  /** 認証・ユーザー管理の部品（DB を使う）。渡さなければ /api/v1 のルートは登録しない（DB なしの試験用）。 */
  services?: AuthServices;
}

const API_PREFIX = '/api/';
/** 保守中でも応答する API（API 2.1）。 */
const MAINTENANCE_EXEMPT = new Set(['/api/v1/notices/active']);

const JSON_BODY_LIMIT_BYTES = 1024 * 1024;

function sendProblem(
  req: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
  auditLogIp: boolean,
): FastifyReply {
  const instance = pathOnly(req.url);
  const problem = toProblem(err, { requestId: req.id, instance });
  // 有効なセッションを持つ要求（制限状態を含む）だけ、利用者の内部 ID を載せる（BUG-013、NFR-013）。Cookie がない、または無効・失効したセッションには載せない。
  const who = req.logUserId === undefined ? {} : { userId: req.logUserId };
  if (problem.unexpected) {
    // 内容はログにだけ残す。利用者には requestId だけを示す（基本設計 6章）。
    req.log.error({ ...who, err }, 'unexpected error');
  } else {
    req.log.info(
      { ...who, errorCode: problem.body.code, status: problem.status },
      'request rejected',
    );
  }
  // 回数制限・混雑は警報の元にする（SEC-006・SEC-062。ログ → メトリクスフィルター → アラーム）。接続元は AUDIT_LOG_IP が on のときだけ。
  if (problem.body.code === 'RATE_LIMITED' || problem.body.code === 'SERVICE_BUSY') {
    logSecurityEvent(
      req.log,
      problem.body.code === 'RATE_LIMITED' ? 'rate_limited' : 'service_busy',
      { path: routePathOf(req), ...(auditLogIp ? { ip: req.ip } : {}) },
    );
  }
  if (problem.retryAfterSeconds !== undefined) {
    void reply.header('retry-after', String(problem.retryAfterSeconds));
  }
  return reply
    .code(problem.status)
    .header('content-type', PROBLEM_CONTENT_TYPE)
    .send(JSON.stringify(problem.body));
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { config } = deps;
  // 型を FastifyBaseLogger に広げて渡す（Fastify のインスタンスの型を既定のものにそろえるため）。
  const baseLogger: FastifyBaseLogger = deps.logger;
  const app = Fastify({
    loggerInstance: baseLogger,
    // 接続元 IP は ALB が付ける X-Forwarded-For の右端の値だけを使う（SEC-004）。
    trustProxy: (_address, hop) => hop < config.trustProxyHops,
    // 要求 ID はサーバーで生成する。クライアントから届く値は信じない。
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    bodyLimit: JSON_BODY_LIMIT_BYTES,
    // 未知のパスにも同じ形のエラーを返すため、自前の 404 を使う。
  });

  // 応答の共通のヘッダー（CSP など。SEC-092 ②）。エラー応答（404・429・503）にも付くよう、onRequest で先に付ける。
  const commonHeaders = securityHeaders({
    production: config.nodeEnv === 'production',
    cspReportOnly: config.cspReportOnly,
  });

  app.addHook('onRequest', (req, reply, done) => {
    void reply.header('x-request-id', req.id);
    void reply.header('x-content-type-options', 'nosniff');
    void reply.headers(commonHeaders);
    // 生の URL ではなく、実際に当たるルート（または デコードしたパス）で決める（SEC-052）。
    if (routePathOf(req).startsWith(API_PREFIX)) {
      void reply.header('x-api-version', '1');
      void reply.header('cache-control', 'no-store');
    }
    done();
  });

  app.addHook('onRequest', (req, reply, done) => {
    const path = routePathOf(req);
    if (config.maintenanceMode && path.startsWith('/api/v1') && !MAINTENANCE_EXEMPT.has(path)) {
      sendProblem(
        req,
        reply,
        new AppError('MAINTENANCE', { retryAfterSeconds: 300 }),
        config.auditLogIp,
      );
      return;
    }
    done();
  });

  // API の本文は JSON のみ（API 2.1）。Fastify が標準で受ける text/plain を外し、ほかは 415 にする。
  // CSV のアップロード（multipart）は、取り込みのインクリメントで専用に登録する。
  app.removeContentTypeParser('text/plain');

  app.setErrorHandler((err, req, reply) => sendProblem(req, reply, err, config.auditLogIp));
  // 画面を配信するとき（WEB_DIST_DIR）：/api 以外で HTML を求める未知のパスは index.html（SPA のフォールバック）。
  const web = config.webDistDir === undefined ? null : registerWebStatic(app, config.webDistDir);
  app.setNotFoundHandler(async (req, reply) => {
    if (web !== null && (await web.fallback(req, reply))) return reply;
    return sendProblem(req, reply, new AppError('NOT_FOUND'), config.auditLogIp);
  });

  registerHealthRoutes(app, { checkDb: deps.checkDb });
  void app.register(registerV1Routes, {
    prefix: '/api/v1',
    ...(deps.services === undefined ? {} : { services: deps.services }),
  });

  return app;
}
