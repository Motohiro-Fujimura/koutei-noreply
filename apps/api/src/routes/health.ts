import type { FastifyInstance } from 'fastify';

const DB_CHECK_TIMEOUT_MS = 2_000;

/**
 * GET /healthz：基盤の正常性確認（ALB のターゲットグループ。API 2.1）。認証なし・バージョンなし。
 * DB に接続できれば 200 {"status":"ok"}、できなければ 503。
 * 無操作の判定を延ばさない（セッションを使わない）。外へ詳細（接続エラーの内容）を返さない。
 */
export function registerHealthRoutes(
  app: FastifyInstance,
  deps: { checkDb: () => Promise<void>; timeoutMs?: number },
): void {
  const timeoutMs = deps.timeoutMs ?? DB_CHECK_TIMEOUT_MS;

  app.get('/healthz', async (req, reply) => {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        deps.checkDb(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('db check timeout')), timeoutMs);
        }),
      ]);
      return await reply.code(200).send({ status: 'ok' });
    } catch (err) {
      req.log.warn({ err }, 'health check failed');
      return await reply.code(503).send({ status: 'unavailable' });
    } finally {
      clearTimeout(timer);
    }
  });
}
