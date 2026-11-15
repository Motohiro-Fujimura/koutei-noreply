/**
 * CSRF 対策（API 2.1、ADR-003、SEC-014）。
 *  1. 変更系（POST・PUT・PATCH・DELETE）は `Origin`（なければ `Sec-Fetch-Site`）が同一オリジンであること。
 *     両方のヘッダーがなければ拒否する（ログイン CSRF の余地を残さない）。
 *  2. セッションに結びつけた `X-CSRF-Token` が一致すること（定数時間で比較）。ログインはトークンがまだないため 1 だけ。
 * 違反はどれも 403 CSRF_TOKEN_INVALID。
 */
import type { FastifyRequest } from 'fastify';
import { AppError } from '../http/app-error.js';
import { safeEqual } from './crypto.js';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function isMutating(method: string): boolean {
  return MUTATING.has(method.toUpperCase());
}

function header(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name];
  return typeof v === 'string' ? v : undefined;
}

/**
 * 同一オリジンからの要求か。判定は次のとおり（どれも満たさなければ false）：
 *  - `Origin` があれば、スキーム・ホストが要求先（Host と、ALB が付ける X-Forwarded-Proto）と一致するか、
 *    設定の許可リスト（開発の例外）にあること。`Sec-Fetch-Site` もあれば `same-origin` であること。
 *  - `Origin` がなければ `Sec-Fetch-Site: same-origin`。
 *  - 両方なければ false。
 */
export function isSameOrigin(req: FastifyRequest, allowedOrigins: readonly string[]): boolean {
  const origin = header(req, 'origin');
  const site = header(req, 'sec-fetch-site');
  if (origin === undefined) return site === 'same-origin';
  if (site !== undefined && site !== 'same-origin') return false;
  if (allowedOrigins.includes(origin)) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false; // `null` など
  }
  const host = header(req, 'host');
  return host !== undefined && parsed.host === host && parsed.protocol === `${req.protocol}:`;
}

/** 変更系で、同一オリジンでなければ 403。GET などは何もしない。 */
export function assertSameOrigin(req: FastifyRequest, allowedOrigins: readonly string[]): void {
  if (isMutating(req.method) && !isSameOrigin(req, allowedOrigins)) {
    throw new AppError('CSRF_TOKEN_INVALID', { detail: '要求の送信元を確認できませんでした。' });
  }
}

/** 変更系で、CSRF トークンが欠けている・一致しなければ 403。 */
export function assertCsrfToken(req: FastifyRequest, expected: string): void {
  if (!isMutating(req.method)) return;
  const token = header(req, 'x-csrf-token');
  if (token === undefined || !safeEqual(token, expected)) {
    throw new AppError('CSRF_TOKEN_INVALID');
  }
}
