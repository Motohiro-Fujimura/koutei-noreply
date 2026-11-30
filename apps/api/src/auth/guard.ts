/**
 * 認証・認可の入口（API 2.7・2.8 の判定の順序。基本設計 6章）。すべての /api/v1 の要求の前に通る。
 *
 *  0. 接続元ごとの回数制限 → 429
 *  1. セッションの有効性（無いもの・失効・無効化・初期パスワードの期限切れ）→ 401
 *  2. セッション状態による制限 → 403（状態別の code）
 *  3. CSRF（変更系）→ 403 CSRF_TOKEN_INVALID
 *  4. 操作の権限（ロール）→ 403 FORBIDDEN
 *  4a. 重要な管理操作の再認証 → 403 REAUTH_REQUIRED
 *  5. 「操作」に数える要求なら last_activity_at を更新（拒否した要求は数えない）
 *
 * 各ルートは `config.policy` で自分の条件を宣言する。宣言のないルートは拒否する（既定は拒否）。
 * 判定はすべて DB から読んだ値で行い、画面の送る値を信じない（NFR-010）。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SessionState, UserRole } from '@app/shared';
import { AppError } from '../http/app-error.js';
import { routePathOf } from '../http/route-path.js';
import { assertCsrfToken, assertSameOrigin } from './csrf.js';
import { isAuthPath, RATE_LIMITS } from './rate-limit.js';
import {
  clearSessionCookieValue,
  deleteSession,
  isReauthFresh,
  judgeSession,
  loadSession,
  parseSessionCookie,
  touchSession,
  type AuthContext,
} from './sessions.js';
import { flushAfterResponse, type AuthServices } from './services.js';

export interface RoutePolicy {
  /**
   * `public`＝認証なし（ログイン。Origin の検査だけ）。
   * `optional`＝セッションがあれば読む（ログアウト。なくても通す）。
   * `session`＝有効なセッションが必要。
   */
  mode: 'public' | 'optional' | 'session';
  /** 許す状態（既定は `ok` だけ）。 */
  states?: readonly SessionState[];
  /** 許す権限（既定はすべて）。 */
  roles?: readonly UserRole[];
  /** 重要な管理操作：直近5分以内の再認証を要する。 */
  reauth?: boolean;
  /** 最後の操作の更新：`always`＝必ず、`throttled`＝60秒に1回まで（既定）、`none`＝更新しない。 */
  activity?: 'always' | 'throttled' | 'none';
}

declare module 'fastify' {
  interface FastifyContextConfig {
    policy?: RoutePolicy;
  }
  interface FastifyRequest {
    /** ガードを通ったセッション（`public` や、`optional` でセッションなしのときは undefined）。 */
    auth?: AuthContext;
    /**
     * エラーのログに載せる利用者の内部 ID（BUG-013、NFR-013）。有効なセッションを持つ要求（制限状態を含む）にだけ、セッションが有効と確かめた時点で入れる。
     * Cookie がない、または無効・失効したセッション（UNAUTHENTICATED）には入れない。
     * `auth` は全部の検査が通ったあとにしか入れない（ハンドラーに渡る意味を保つ）ので、CSRF・権限の失敗でも
     * 「誰の要求か」をログに残せるよう別に持つ。表示名・ログイン ID は持たない。
     */
    logUserId?: string;
  }
}

/** 制限状態ごとの、許されない API を呼んだときのエラー（API 2.7）。 */
const RESTRICTION_CODE = {
  mfa_verification_required: 'MFA_VERIFICATION_REQUIRED',
  password_change_required: 'PASSWORD_CHANGE_REQUIRED',
  mfa_enrollment_required: 'MFA_ENROLLMENT_REQUIRED',
} as const;

/** 失効の理由ごとのエラー（API 2.6：初期パスワードの期限切れは INITIAL_PASSWORD_EXPIRED）。 */
function unauthenticated(
  reason: 'expired' | 'user_disabled' | 'initial_password_expired',
): AppError {
  return reason === 'initial_password_expired'
    ? new AppError('INITIAL_PASSWORD_EXPIRED')
    : new AppError('UNAUTHENTICATED');
}

/** 応答に Cookie の削除を付ける（失効したセッションの Cookie を残さない）。 */
function clearCookie(
  req: FastifyRequest,
  reply: { header: (k: string, v: string) => unknown },
): void {
  if (parseSessionCookie(req.headers.cookie) !== null) {
    reply.header('set-cookie', clearSessionCookieValue());
  }
}

export function registerAuthGuard(app: FastifyInstance, services: AuthServices): void {
  const { config, prisma, rateLimiter } = services;

  app.addHook('onRequest', (req, _reply, done) => {
    try {
      // 種別は、生の URL ではなく実際に当たるルートで決める（SEC-052。%6Cogin のようなエンコードで外されない）。
      const isAuth = isAuthPath(routePathOf(req));
      rateLimiter.hit(
        `${isAuth ? 'auth' : 'general'}:${req.ip}`,
        isAuth ? RATE_LIMITS.authPerMinute : RATE_LIMITS.generalPerMinute,
      );
      done();
    } catch (err) {
      done(err as Error);
    }
  });

  app.addHook('onRequest', async (req, reply) => {
    const policy = req.routeOptions.config.policy;
    if (policy === undefined) throw new AppError('FORBIDDEN'); // 宣言のないルートは拒否

    if (policy.mode === 'public') {
      assertSameOrigin(req, config.auth.allowedOrigins);
      return;
    }

    const rawId = parseSessionCookie(req.headers.cookie);
    const loaded = rawId === null ? null : await loadSession(prisma, rawId);
    if (loaded === null) {
      // セッションがなくても通す（ログアウト：守るものがなく、何も変わらない。Cookie の削除だけ付ける）。
      if (policy.mode === 'optional') {
        clearCookie(req, reply);
        return;
      }
      clearCookie(req, reply);
      throw new AppError('UNAUTHENTICATED');
    }

    const now = services.now();
    const verdict = judgeSession(loaded.user, loaded.session, now);
    if (!verdict.valid) {
      await deleteSession(prisma, loaded.session.idHash);
      clearCookie(req, reply);
      if (policy.mode === 'optional') return; // 失効済みはセッションなしと同じ（ログアウトは 204）
      throw unauthenticated(verdict.reason);
    }
    const { state } = verdict;
    req.logUserId = loaded.user.id;

    // 2. 状態による制限。ok の状態でその API が許されていなければ（例：登録済みの管理者が第二要素の確認を呼ぶ）FORBIDDEN。
    const allowedStates = policy.states ?? (['ok'] as const);
    if (!allowedStates.includes(state)) {
      throw new AppError(state === 'ok' ? 'FORBIDDEN' : RESTRICTION_CODE[state]);
    }

    // 3. CSRF
    assertSameOrigin(req, config.auth.allowedOrigins);
    assertCsrfToken(req, loaded.session.csrfToken);

    // 4. 権限
    if (policy.roles !== undefined && !policy.roles.includes(loaded.user.role)) {
      throw new AppError('FORBIDDEN');
    }
    // 4a. 再認証
    if (policy.reauth === true && !isReauthFresh(loaded.session, now)) {
      throw new AppError('REAUTH_REQUIRED');
    }

    // 5. 「操作」に数える
    // 画面の自動の取り直し（20秒のポーリングが起こす再取得など）は、GET に `X-Background-Refresh: 1` を付けて
    // 「操作」に数えない（RV4-001。数えると無操作60分の失効が働かない。NFR-009）。GET 以外では印を無視する
    // （変更を起こす要求を操作に数えない抜け道にしない）。明示の `always`（#3）は印があっても数える。
    const background = req.method === 'GET' && req.headers['x-background-refresh'] === '1';
    const declared = policy.activity ?? 'throttled';
    const activity = background && declared === 'throttled' ? 'none' : declared;
    let session = loaded.session;
    if (activity !== 'none') {
      session = { ...session, lastActivityAt: await touchSession(prisma, session, now, activity) };
    }
    req.auth = { user: loaded.user, session, state };
  });

  app.addHook('onResponse', async (req) => {
    await flushAfterResponse(req, services.logger);
  });
}
