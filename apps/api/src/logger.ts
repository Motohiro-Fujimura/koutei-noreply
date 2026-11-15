/**
 * 構造化ログ（pino）。標準出力に JSON で出し、ECS から CloudWatch Logs に送る（基本設計 6章、NFR-013）。
 *
 * 方針（SEC-019）：
 *  - 要求本文・Cookie・認証ヘッダーは記録しない（要求のシリアライザが出す項目を限定する）。
 *  - URL はクエリ文字列を除いたパスだけ記録する（トークン類が URL に載る事故を避ける）。
 *  - 念のため、ログに渡されたオブジェクトは共有パッケージの redact() で秘密の項目名を伏せる。
 */
import { pino, type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { redact } from '@app/shared';
import type { Config } from './config.js';
import { findSqlState } from './db/sql-state.js';

/** クエリ文字列を除いたパス。 */
export function pathOnly(url: string): string {
  const i = url.indexOf('?');
  return i < 0 ? url : url.slice(0, i);
}

interface SerializedError {
  type: string;
  message: string;
  stack?: string;
  code?: string;
  sqlState?: string;
  cause?: SerializedError;
}

/**
 * エラーのログ用の形（SEC-041、RV0-017）。種類・メッセージ・スタック・コード（Prisma のコード・SQLSTATE）・
 * cause の連鎖（同じ項目だけ）に限る。pg の detail（`Key (login_id)=(…)`）・Prisma の meta・where など、
 * 個人情報や入力値を含みうる項目は出さない。Error でない値は種類だけ。
 */
export function serializeError(err: unknown, depth = 0): SerializedError {
  if (!(err instanceof Error)) return { type: typeof err, message: '(not an Error)' };
  const out: SerializedError = { type: err.name, message: err.message };
  if (err.stack !== undefined) out.stack = err.stack;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string') out.code = code;
  const sqlState = findSqlState(err);
  if (sqlState !== undefined) out.sqlState = sqlState;
  if (err.cause !== undefined && depth < 3) out.cause = serializeError(err.cause, depth + 1);
  return out;
}

export function loggerOptions(level: Config['logLevel']): LoggerOptions {
  return {
    level,
    base: undefined,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level: (label) => ({ level: label }),
      // req・res・err は下のシリアライザが出す項目を限定する。ここで深く走査すると、Fastify の要求オブジェクト
      // （プロトタイプの getter など）を壊すため除く。
      log: (obj) => {
        const { req, res, err, ...rest } = obj;
        return {
          ...(redact(rest) as Record<string, unknown>),
          ...(req === undefined ? {} : { req }),
          ...(res === undefined ? {} : { res }),
          ...(err === undefined ? {} : { err }),
        };
      },
    },
    serializers: {
      req: (req: { id?: string; method?: string; url?: string }) => ({
        requestId: req.id,
        method: req.method,
        path: pathOnly(req.url ?? ''),
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
      err: serializeError,
    },
  };
}

export function createLogger(
  config: Pick<Config, 'logLevel'>,
  destination?: DestinationStream,
): Logger {
  const options = loggerOptions(config.logLevel);
  return destination ? pino(options, destination) : pino(options);
}
