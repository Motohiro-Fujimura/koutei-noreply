/**
 * 認証 API（DES-054。API 4.1 #1〜#7・#64）。
 * 状態の遷移と順序は API 2.7、ロックの数え方はデータ編 2.2.3、監査ログは 2.11。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  changePasswordRequestSchema,
  enrollRequestSchema,
  loginRequestSchema,
  SESSION_LIMITS,
  toJstIso,
  TOTP,
  totpCodeRequestSchema,
  type ErrorCode,
  type MfaEnrollment,
  type ReauthResponse,
  type Session,
} from '@app/shared';
import { AppError } from '../http/app-error.js';
import { parseInput } from '../http/parse-input.js';
import {
  auditContextOf,
  writeAdminEvent,
  writeAudit,
  type AuditAction,
  type AuditContext,
} from '../auth/audit.js';
import {
  asBytes,
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  needsReencrypt,
  safeEqual,
  sha256,
} from '../auth/crypto.js';
import { hashEnrollmentCode } from '../auth/enroll-code.js';
import { RATE_LIMITS } from '../auth/rate-limit.js';
import { runAfterResponse, type AuthServices } from '../auth/services.js';
import {
  AUTH_USER_SELECT,
  clearSessionCookieValue,
  deleteSession,
  deleteUserSessions,
  deriveState,
  insertSession,
  newAbsoluteExpiry,
  parseSessionCookie,
  readCursor,
  sessionCookieValue,
  toSessionDto,
  type AuthContext,
  type AuthUser,
  type Db,
  type NewSession,
} from '../auth/sessions.js';
import {
  clearThrottle,
  loginKeyOf,
  lockedForSuccess,
  normalizeLoginId,
  recordFailure,
  refundAttempt,
  reserveAttempt,
  type ThrottleStatus,
} from '../auth/throttle.js';
import { buildOtpauthUri, generateTotpSecret, matchTotp } from '../auth/totp.js';

const ALL_STATES = [
  'ok',
  'mfa_verification_required',
  'password_change_required',
  'mfa_enrollment_required',
] as const;

/** 呼び出し側（ルート）が必ず持つ認証済みの文脈。ガードが入れる。 */
function authOf(req: FastifyRequest): AuthContext {
  if (req.auth === undefined) throw new AppError('UNAUTHENTICATED');
  return req.auth;
}

export function registerAuthRoutes(app: FastifyInstance, s: AuthServices): void {
  const { config, prisma } = s;
  const loginKey = (loginId: string): string => loginKeyOf(config.auth.loginKeyHmacKey, loginId);
  const auditCtx = (req: FastifyRequest): AuditContext => auditContextOf(req, config.auditLogIp);

  /** 新しいセッションを発行して応答する（Cookie と Session）。 */
  async function respondWithSession(
    reply: FastifyReply,
    p: { user: AuthUser; created: NewSession },
  ): Promise<Session> {
    const state = deriveState(p.user, p.created.session);
    const cursor = await readCursor(prisma);
    void reply.header('set-cookie', sessionCookieValue(p.created.rawId));
    return toSessionDto({ user: p.user, session: p.created.session, state, cursor });
  }

  /**
   * 確保した試行（照合の前に reserveAttempt で数えたもの。SEC-053）。結果が決まるまで settled は false で、
   * 失敗の確定・成功の処理（行の削除・返却）をしないまま終わったら、finally で返す（数えない失敗・例外のとき）。
   */
  interface Attempt {
    key: string;
    settled: boolean;
    /**
     * 資格（パスワード・コード）の照合で「誤り」と分かったか。誤りの後は、想定外の例外で試行を返さない（SEC-065）：
     * 誤った資格の失敗を記録するトランザクションが失敗しても、数えないまま終わらせないため。
     * 正しい資格の後の例外（新パスワードのハッシュ化の混雑・成功のトランザクションの巻き戻し）は、
     * 推測の回数にならないので、finally で返す（SEC-068）。
     */
    credentialWrong: boolean;
  }

  /** ロックの応答。ロック中の ID への試行は、接続元ごとにさらに絞る（SEC-005）。 */
  function lockedError(req: FastifyRequest, status: ThrottleStatus): AppError {
    s.rateLimiter.hit(`locked:${req.ip}`, RATE_LIMITS.lockedAttemptsPerMinute);
    return new AppError('ACCOUNT_LOCKED', { retryAfterSeconds: status.retryAfterSeconds });
  }

  /**
   * 照合の前に試行を確保して、fn を実行する。ロック中・同時の確保が上限なら、照合せずに ACCOUNT_LOCKED。
   * （確認してから照合し、あとで記録する順だと、同時に送られた要求が全部確認を通ってしまう。）
   */
  async function withAttempt<T>(
    req: FastifyRequest,
    user: AuthUser,
    fn: (attempt: Attempt) => Promise<T>,
  ): Promise<T> {
    const key = loginKey(user.loginId);
    const status = await reserveAttempt(prisma, key);
    if (status.locked) throw lockedError(req, status);
    const attempt: Attempt = { key, settled: false, credentialWrong: false };
    try {
      return await fn(attempt);
    } finally {
      // 誤った資格の失敗として数えるもの以外は返す（照合の前の拒否・Argon2 の混雑・正しい資格の後の例外。SEC-065・068）。
      if (!attempt.settled && !attempt.credentialWrong) {
        await refundAttempt(prisma, key).catch((err: unknown) => {
          s.logger.warn({ err, requestId: req.id }, 'refund of a reserved attempt failed');
        });
      }
    }
  }

  /**
   * 照合の後の「数えない結果」（規則違反の新パスワード・登録コードが消えていた・初期パスワードの期限切れ）で、
   * 確保した試行を明示して返す。例外のときの自動の返却（finally）とは別（SEC-065）。
   */
  async function releaseAttempt(req: FastifyRequest, attempt: Attempt): Promise<void> {
    // 返却の失敗で、本来返す結果（401・400）を 500 に置き換えない。失敗は警告に残す（RV2-004）。
    await refundAttempt(prisma, attempt.key).catch((err: unknown) => {
      s.logger.warn({ err, requestId: req.id }, 'refund of a reserved attempt failed');
    });
    attempt.settled = true;
  }

  /**
   * 第二要素・再認証の API の入口：利用者ごとに同時1件・1分5件に絞る（接続元・セッションに頼らない。SEC-053④）。
   * 検証の前（入力の検査・照合より前）に行う。
   */
  async function gated<T>(auth: AuthContext, fn: () => Promise<T>): Promise<T> {
    const leave = s.sensitiveGate.enter(auth.user.id);
    try {
      return await fn();
    } finally {
      leave();
    }
  }

  /**
   * 成功の処理の終わりに、確保した試行を整理する：消す（clear）か、返す（refund。管理者のパスワード照合など、
   * 第二要素の成功まで回数を残すもの）。成功のトランザクションの最初に lockedForSuccess で行を押さえてから呼ぶ。
   */
  async function finishAttempt(tx: Db, attempt: Attempt, mode: 'clear' | 'refund'): Promise<void> {
    if (mode === 'clear') await clearThrottle(tx, attempt.key);
    else await refundAttempt(tx, attempt.key);
  }

  /** 成功の処理の途中でロックされていた要求（成功にしない）：監査に残して ACCOUNT_LOCKED。 */
  async function rejectLockedAtSuccess(
    req: FastifyRequest,
    auth: AuthContext,
    action: AuditAction,
    status: ThrottleStatus,
  ): Promise<never> {
    await writeAudit(prisma, auditCtx(req), {
      action,
      result: 'failure',
      actorUserId: auth.user.id,
      targetType: 'user',
      targetId: auth.user.id,
      reasonCode: 'locked',
    });
    throw lockedError(req, status);
  }

  /**
   * 認証の資格（パスワード・コード）の誤りを確定し、監査ログに残して、エラーを投げる。
   * 数えるのは確保のときに済んでいる。この失敗でロックされた（5回目）ら、このセッションを削除する（API 4.1 #5〜#7・#64）。
   */
  async function failCredential(
    req: FastifyRequest,
    reply: FastifyReply,
    auth: AuthContext,
    attempt: Attempt,
    p: { action: AuditAction; reason: string; error: ErrorCode },
  ): Promise<never> {
    attempt.credentialWrong = true; // 誤りの確定。以後の例外では試行を返さない（数えたまま残す）
    const locked = await prisma.$transaction(async (tx) => {
      const status = await recordFailure(tx, attempt.key);
      await writeAudit(tx, auditCtx(req), {
        action: p.action,
        result: 'failure',
        actorUserId: auth.user.id,
        targetType: 'user',
        targetId: auth.user.id,
        reasonCode: p.reason,
        detail: status.locked ? { lockedNow: true } : null,
      });
      if (status.locked) await deleteSession(tx, auth.session.idHash);
      return status;
    });
    attempt.settled = true;
    if (locked.locked) {
      void reply.header('set-cookie', clearSessionCookieValue());
      throw new AppError('ACCOUNT_LOCKED', { retryAfterSeconds: locked.retryAfterSeconds });
    }
    throw new AppError(p.error);
  }

  /** TOTP の秘密（暗号化されたもの）を復号する。 */
  function decryptSecret(userId: string, blob: Uint8Array): Buffer {
    return decryptTotpSecret(Buffer.from(blob), userId, {
      keys: config.auth.totpKeys,
      currentKeyId: config.auth.totpKeyId,
    });
  }

  /**
   * 保存した TOTP の秘密でコードを照合する。成功したとき、古い鍵 ID で暗号化されていれば、現在の鍵で暗号化し直した
   * 値を返す（SEC-060。古い鍵を外せるようにする）。書き込みは「読んだ値のままのとき」だけ行う（guard）。
   */
  function checkStoredTotp(
    userId: string,
    blob: Uint8Array | null,
    code: string,
    nowMs: number,
  ): {
    step: number | null;
    guard: { totpSecretEnc?: Uint8Array<ArrayBuffer> };
    upgrade: { totpSecretEnc?: Uint8Array<ArrayBuffer> };
  } {
    if (blob === null) return { step: null, guard: {}, upgrade: {} };
    const secret = decryptSecret(userId, blob);
    const step = matchTotp(secret, code, nowMs);
    if (step === null || !needsReencrypt(Buffer.from(blob), config.auth.totpKeyId)) {
      return { step, guard: {}, upgrade: {} };
    }
    return {
      step,
      guard: { totpSecretEnc: asBytes(Buffer.from(blob)) },
      upgrade: {
        totpSecretEnc: asBytes(
          encryptTotpSecret(secret, userId, {
            keys: config.auth.totpKeys,
            currentKeyId: config.auth.totpKeyId,
          }),
        ),
      },
    };
  }

  // ---- #1 POST /auth/login ----
  app.post('/auth/login', { config: { policy: { mode: 'public' } } }, async (req, reply) => {
    const body = parseInput(loginRequestSchema, req.body ?? {});
    const key = loginKey(body.loginId);
    const now = s.now();

    // 試行は照合の前に確保する（SEC-053）。ユーザーの取得は並べて行う。
    const [reservation, user] = await Promise.all([
      reserveAttempt(prisma, key),
      prisma.user.findUnique({
        where: { loginId: normalizeLoginId(body.loginId) },
        select: { ...AUTH_USER_SELECT, passwordHash: true, anonymizedAt: true },
      }),
    ]);

    if (reservation.locked) {
      // ロック中の ID への試行は、接続元ごとにさらに絞る（SEC-005）。重い計算の前に断る（SEC-003）。
      s.rateLimiter.hit(`locked:${req.ip}`, RATE_LIMITS.lockedAttemptsPerMinute);
      // Argon2 の照合は、ロック中も1回行う（所要時間をそろえる。SEC-015）。本物のハッシュとは照合しない。
      await s.hasher.verify(await s.hasher.dummyHash(), body.password);
      await writeAudit(prisma, auditCtx(req), {
        action: 'auth.login',
        result: 'failure',
        ...(user ? { targetType: 'user', targetId: user.id } : { attemptedLoginKey: key }),
        reasonCode: 'locked',
      });
      throw new AppError('ACCOUNT_LOCKED', { retryAfterSeconds: reservation.retryAfterSeconds });
    }
    const attempt: Attempt = { key, settled: false, credentialWrong: false };

    try {
      // すべての分岐で Argon2 の照合をちょうど1回行う（存在しない ID・無効も同じ。SEC-015）。
      const usable = user !== null && user.isActive && user.anonymizedAt === null;
      const passwordOk = await s.hasher.verify(
        usable ? user.passwordHash : await s.hasher.dummyHash(),
        body.password,
      );

      if (!usable || !passwordOk) {
        attempt.credentialWrong = true; // 誤りの失敗を記録する途中の例外では、数えたまま残す（SEC-065）
        const status = await prisma.$transaction(async (tx) => {
          const st = await recordFailure(tx, key);
          await writeAudit(tx, auditCtx(req), {
            action: 'auth.login',
            result: 'failure',
            // 存在する ID は利用者 ID だけ、存在しない ID は HMAC だけを残す（SEC-013）。
            ...(user ? { targetType: 'user', targetId: user.id } : { attemptedLoginKey: key }),
            reasonCode: user !== null && !usable ? 'inactive' : 'bad_credentials',
            detail: st.locked ? { lockedNow: true } : null,
          });
          return st;
        });
        attempt.settled = true;
        throw status.locked
          ? new AppError('ACCOUNT_LOCKED', { retryAfterSeconds: status.retryAfterSeconds })
          : new AppError('LOGIN_FAILED');
      }

      // パスワードが正しく、初期パスワードの72時間を過ぎている（失敗回数には数えない。REQ-058）。
      if (
        user.mustChangePassword &&
        user.initialPasswordExpiresAt !== null &&
        now >= user.initialPasswordExpiresAt
      ) {
        await writeAudit(prisma, auditCtx(req), {
          action: 'auth.login',
          result: 'failure',
          targetType: 'user',
          targetId: user.id,
          reasonCode: 'initial_password_expired',
        });
        await releaseAttempt(req, attempt); // 数えない結果（明示して返す）
        throw new AppError('INITIAL_PASSWORD_EXPIRED');
      }

      const authUser: AuthUser = {
        id: user.id,
        loginId: user.loginId,
        displayName: user.displayName,
        role: user.role,
        isActive: user.isActive,
        mustChangePassword: user.mustChangePassword,
        initialPasswordExpiresAt: user.initialPasswordExpiresAt,
        totpEnrolledAt: user.totpEnrolledAt,
      };
      const oldId = parseSessionCookie(req.headers.cookie);
      const outcome = await prisma.$transaction(async (tx) => {
        // 確認から成功までの間にロックされた要求は、成功にしない（SEC-053③）。
        // 第二要素が残る管理者は、第二要素の確認・登録の成功まで失敗回数を消さない
        // （ログインと誤ったコードの入力を繰り返して、コードの総当たりの回数制限を回避させないため）。
        const locked = await lockedForSuccess(tx, attempt.key);
        if (locked.locked) return { kind: 'locked' as const, locked };
        await finishAttempt(tx, attempt, authUser.role !== 'admin' ? 'clear' : 'refund');
        // 古い Cookie のセッションは破棄して新しい ID を発行する（固定化の防止）。
        if (oldId !== null) await deleteSession(tx, sha256(oldId));
        const c = await insertSession(tx, {
          userId: user.id,
          now,
          absoluteExpiresAt: newAbsoluteExpiry(now),
          mfaVerifiedAt: null,
          reauthAt: null,
        });
        await writeAudit(tx, auditCtx(req), {
          action: 'auth.login',
          result: 'success',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
        });
        return { kind: 'ok' as const, created: c };
      });
      attempt.settled = true;
      if (outcome.kind === 'locked') {
        await writeAudit(prisma, auditCtx(req), {
          action: 'auth.login',
          result: 'failure',
          targetType: 'user',
          targetId: user.id,
          reasonCode: 'locked',
        });
        throw lockedError(req, outcome.locked);
      }
      const { created } = outcome;

      // パラメータを引き上げたときの再ハッシュは、応答の後に行う（応答時間に差を出さない。SEC-015）。
      if (s.hasher.needsRehash(user.passwordHash)) {
        runAfterResponse(req, async () => {
          const rehashed = await s.hasher.hash(body.password);
          // 同じハッシュのままのときだけ更新（その間にパスワードが変わっていたら上書きしない）。
          await prisma.user.updateMany({
            where: { id: user.id, passwordHash: user.passwordHash },
            data: { passwordHash: rehashed },
          });
        });
      }
      return await respondWithSession(reply, { user: authUser, created });
    } finally {
      if (!attempt.settled && !attempt.credentialWrong) {
        await refundAttempt(prisma, key).catch((err: unknown) => {
          s.logger.warn({ err, requestId: req.id }, 'refund of a reserved attempt failed');
        });
      }
    }
  });

  // ---- #2 POST /auth/logout ----
  app.post(
    '/auth/logout',
    { config: { policy: { mode: 'optional', states: ALL_STATES, activity: 'none' } } },
    async (req, reply) => {
      const auth = req.auth;
      if (auth !== undefined) {
        await prisma.$transaction(async (tx) => {
          await deleteSession(tx, auth.session.idHash);
          await writeAudit(tx, auditCtx(req), {
            action: 'auth.logout',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'user',
            targetId: auth.user.id,
          });
        });
      }
      return reply.header('set-cookie', clearSessionCookieValue()).code(204).send();
    },
  );

  // ---- #3 GET /auth/session ----
  app.get(
    '/auth/session',
    { config: { policy: { mode: 'session', states: ALL_STATES, activity: 'always' } } },
    async (req) => {
      const { user, session, state } = authOf(req);
      return toSessionDto({ user, session, state, cursor: await readCursor(prisma) });
    },
  );

  // ---- #4 POST /auth/password ----
  app.post(
    '/auth/password',
    {
      config: {
        policy: { mode: 'session', states: ['password_change_required', 'ok'] },
      },
    },
    async (req, reply) => {
      const auth = authOf(req);
      const body = parseInput(changePasswordRequestSchema, req.body ?? {});
      return withAttempt(req, auth.user, async (attempt) => {
        const row = await prisma.user.findUniqueOrThrow({
          where: { id: auth.user.id },
          select: { passwordHash: true },
        });
        const currentOk = await s.hasher.verify(row.passwordHash, body.currentPassword);
        if (!currentOk) {
          // 失敗回数に数える。401 にしないのは、画面がログイン画面へ戻らないため（API 2.6）。
          return failCredential(req, reply, auth, attempt, {
            action: 'auth.password.change',
            reason: 'bad_current_password',
            error: 'CURRENT_PASSWORD_INCORRECT',
          });
        }

        try {
          await s.passwordPolicy.assertAcceptable({
            field: 'newPassword',
            password: body.newPassword,
            loginId: auth.user.loginId,
            currentPassword: body.currentPassword,
          });
        } catch (err) {
          await writeAudit(prisma, auditCtx(req), {
            action: 'auth.password.change',
            result: 'failure',
            actorUserId: auth.user.id,
            targetType: 'user',
            targetId: auth.user.id,
            reasonCode: 'policy',
          });
          await releaseAttempt(req, attempt); // 規則違反は失敗回数に数えない（明示して返す）
          throw err;
        }

        const newHash = await s.hasher.hash(body.newPassword); // 重い計算はトランザクションの外
        const now = s.now();
        const updatedUser: AuthUser = {
          ...auth.user,
          mustChangePassword: false,
          initialPasswordExpiresAt: null,
        };
        const outcome = await prisma.$transaction(async (tx) => {
          // 確認から成功までの間にロックされた要求は、成功にしない（SEC-053③）。
          const locked = await lockedForSuccess(tx, attempt.key);
          if (locked.locked) return { kind: 'locked' as const, locked };
          await finishAttempt(tx, attempt, auth.user.role !== 'admin' ? 'clear' : 'refund');
          await tx.user.update({
            where: { id: auth.user.id },
            data: {
              passwordHash: newHash,
              mustChangePassword: false,
              initialPasswordExpiresAt: null,
              passwordChangedAt: now,
              updatedAt: now,
            },
          });
          // 同じ利用者の他のセッションはすべて削除し、この端末だけ新しいセッションにする（ADR-003）。
          await deleteUserSessions(tx, auth.user.id);
          const c = await insertSession(tx, {
            userId: auth.user.id,
            now,
            absoluteExpiresAt: auth.session.absoluteExpiresAt,
            mfaVerifiedAt: auth.session.mfaVerifiedAt,
            reauthAt: auth.session.reauthAt,
          });
          await writeAudit(tx, auditCtx(req), {
            action: 'auth.password.change',
            result: 'success',
            actorUserId: auth.user.id,
            targetType: 'user',
            targetId: auth.user.id,
          });
          return { kind: 'ok' as const, created: c };
        });
        attempt.settled = true;
        if (outcome.kind === 'locked') {
          return rejectLockedAtSuccess(req, auth, 'auth.password.change', outcome.locked);
        }
        return respondWithSession(reply, { user: updatedUser, created: outcome.created });
      });
    },
  );

  // ---- #5 POST /auth/mfa/verify ----
  app.post(
    '/auth/mfa/verify',
    {
      config: {
        policy: { mode: 'session', states: ['mfa_verification_required'], roles: ['admin'] },
      },
    },
    async (req, reply) => {
      const auth = authOf(req);
      return gated(auth, async () => {
        const body = parseInput(totpCodeRequestSchema, req.body ?? {});
        return withAttempt(req, auth.user, async (attempt) => {
          const now = s.now();
          const row = await prisma.user.findUniqueOrThrow({
            where: { id: auth.user.id },
            select: { totpSecretEnc: true },
          });
          const checked = checkStoredTotp(
            auth.user.id,
            row.totpSecretEnc,
            body.code,
            now.getTime(),
          );
          const step = checked.step;
          const fail = (reason: string) =>
            failCredential(req, reply, auth, attempt, {
              action: 'auth.mfa.verify',
              reason,
              error: 'MFA_CODE_INVALID',
            });
          if (step === null) return fail('mfa_invalid');

          const outcome = await prisma.$transaction(async (tx) => {
            // 確認から成功までの間にロックされた要求は、成功にしない（SEC-053③）。
            const locked = await lockedForSuccess(tx, attempt.key);
            if (locked.locked) return { kind: 'locked' as const, locked };
            // 受理した区間番号を条件付きで記録する。0行なら、同じか古い区間の再利用（同時の二重送信にも有効）。
            const cas = await tx.user.updateMany({
              where: {
                id: auth.user.id,
                totpEnrolledAt: { not: null },
                OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }],
                ...checked.guard,
              },
              data: { totpLastStep: BigInt(step), ...checked.upgrade },
            });
            if (cas.count === 0) return { kind: 'reused' as const };
            await deleteSession(tx, auth.session.idHash);
            await finishAttempt(tx, attempt, 'clear');
            const c = await insertSession(tx, {
              userId: auth.user.id,
              now,
              absoluteExpiresAt: auth.session.absoluteExpiresAt,
              mfaVerifiedAt: now,
              // 確認の直後の5分間は、重要な管理操作で再入力を求めない（API 4.1 #64）。
              reauthAt: now,
            });
            await writeAudit(tx, auditCtx(req), {
              action: 'auth.mfa.verify',
              result: 'success',
              actorUserId: auth.user.id,
              targetType: 'user',
              targetId: auth.user.id,
            });
            return { kind: 'ok' as const, created: c };
          });
          if (outcome.kind === 'locked') {
            return rejectLockedAtSuccess(req, auth, 'auth.mfa.verify', outcome.locked);
          }
          if (outcome.kind === 'reused') return fail('mfa_reused');
          attempt.settled = true;
          return respondWithSession(reply, { user: auth.user, created: outcome.created });
        });
      });
    },
  );

  // ---- #6 POST /auth/mfa/enroll ----
  app.post(
    '/auth/mfa/enroll',
    {
      config: {
        policy: { mode: 'session', states: ['mfa_enrollment_required', 'ok'], roles: ['admin'] },
      },
    },
    async (req, reply): Promise<MfaEnrollment> => {
      const auth = authOf(req);
      return gated(auth, async () => {
        const body = parseInput(enrollRequestSchema, req.body ?? {});
        const early = await prisma.user.findUniqueOrThrow({
          where: { id: auth.user.id },
          select: { totpEnrolledAt: true },
        });
        if (early.totpEnrolledAt !== null) throw new AppError('MFA_ALREADY_ENROLLED');
        return withAttempt(req, auth.user, async (attempt) => {
          const now = s.now();
          const row = await prisma.user.findUniqueOrThrow({
            where: { id: auth.user.id },
            select: { totpEnrolledAt: true, mfaEnrollCodeHash: true, mfaEnrollCodeExpiresAt: true },
          });
          if (row.totpEnrolledAt !== null) throw new AppError('MFA_ALREADY_ENROLLED');

          // コードがない・期限切れ・使用済み：他の管理者に発行し直してもらう（失敗回数には数えない）。
          if (
            row.mfaEnrollCodeHash === null ||
            row.mfaEnrollCodeExpiresAt === null ||
            now >= row.mfaEnrollCodeExpiresAt
          ) {
            await writeAudit(prisma, auditCtx(req), {
              action: 'auth.mfa.enroll',
              result: 'failure',
              actorUserId: auth.user.id,
              targetType: 'user',
              targetId: auth.user.id,
              reasonCode: 'enroll_code_expired',
            });
            throw new AppError('MFA_ENROLLMENT_CODE_EXPIRED');
          }
          // 登録コードの HMAC を定数時間で比べる（SEC-001）。誤りはログインの失敗回数に数える。
          const submitted = hashEnrollmentCode(config.auth.enrollCodeHmacKey, body.enrollmentCode);
          const codeMatches = safeEqual(submitted, Buffer.from(row.mfaEnrollCodeHash));
          if (!codeMatches) {
            return failCredential(req, reply, auth, attempt, {
              action: 'auth.mfa.enroll',
              reason: 'enroll_code_invalid',
              error: 'MFA_ENROLLMENT_CODE_INVALID',
            });
          }

          // 秘密を発行して暗号化して保存する（登録の途中。totp_enrolled_at は NULL のまま。再度呼ぶと置き換える）。
          const secret = generateTotpSecret();
          const outcome = await prisma.$transaction(async (tx) => {
            // 確認から保存までの間にロックされた要求は、成功にしない（SEC-053③）。
            const locked = await lockedForSuccess(tx, attempt.key);
            if (locked.locked) return { kind: 'locked' as const, locked };
            // コードの照合から保存までの間に、コードが消えた（初期化・登録の完了）ら保存しない。
            const saved = await tx.user.updateMany({
              where: {
                id: auth.user.id,
                totpEnrolledAt: null,
                mfaEnrollCodeHash: { not: null },
                mfaEnrollCodeExpiresAt: { gt: now },
              },
              data: {
                totpSecretEnc: asBytes(
                  encryptTotpSecret(secret, auth.user.id, {
                    keys: config.auth.totpKeys,
                    currentKeyId: config.auth.totpKeyId,
                  }),
                ),
                totpLastStep: null,
              },
            });
            // コードの照合は失敗ではないので、確保した試行は返す。
            await finishAttempt(tx, attempt, 'refund');
            return { kind: 'ok' as const, saved: saved.count };
          });
          attempt.settled = true;
          if (outcome.kind === 'locked') {
            return rejectLockedAtSuccess(req, auth, 'auth.mfa.enroll', outcome.locked);
          }
          if (outcome.saved === 0) throw new AppError('MFA_ENROLLMENT_CODE_EXPIRED');
          return {
            otpauthUri: buildOtpauthUri(secret, auth.user.loginId),
            secret: base32Encode(secret),
            issuer: TOTP.issuer,
            accountName: auth.user.loginId,
          };
        });
      });
    },
  );

  // ---- #7 POST /auth/mfa/enroll/confirm ----
  app.post(
    '/auth/mfa/enroll/confirm',
    {
      config: {
        policy: { mode: 'session', states: ['mfa_enrollment_required', 'ok'], roles: ['admin'] },
      },
    },
    async (req, reply) => {
      const auth = authOf(req);
      return gated(auth, async () => {
        const body = parseInput(totpCodeRequestSchema, req.body ?? {});
        const early = await prisma.user.findUniqueOrThrow({
          where: { id: auth.user.id },
          select: { totpEnrolledAt: true, totpSecretEnc: true },
        });
        if (early.totpEnrolledAt !== null) throw new AppError('MFA_ALREADY_ENROLLED');
        if (early.totpSecretEnc === null) throw new AppError('MFA_ENROLLMENT_NOT_STARTED');
        return withAttempt(req, auth.user, async (attempt) => {
          const now = s.now();
          // 確保の後に読み直す（確保の前に読んだ秘密を使わない）。
          const row = await prisma.user.findUniqueOrThrow({
            where: { id: auth.user.id },
            select: { totpEnrolledAt: true, totpSecretEnc: true },
          });
          if (row.totpEnrolledAt !== null) throw new AppError('MFA_ALREADY_ENROLLED');
          if (row.totpSecretEnc === null) throw new AppError('MFA_ENROLLMENT_NOT_STARTED');

          const step = matchTotp(
            decryptSecret(auth.user.id, row.totpSecretEnc),
            body.code,
            now.getTime(),
          );
          const fail = (reason: string) =>
            failCredential(req, reply, auth, attempt, {
              action: 'auth.mfa.enroll',
              reason,
              error: 'MFA_CODE_INVALID',
            });
          if (step === null) return fail('mfa_invalid');

          const outcome = await prisma.$transaction(async (tx) => {
            const locked = await lockedForSuccess(tx, attempt.key);
            if (locked.locked) return { kind: 'locked' as const, locked };
            const cas = await tx.user.updateMany({
              where: {
                id: auth.user.id,
                totpEnrolledAt: null,
                // 登録コードがまだ残っていること（#6 のあとに初期化・失効で消えていたら登録させない。SEC-059）。
                mfaEnrollCodeHash: { not: null },
                OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }],
              },
              data: {
                totpEnrolledAt: now,
                totpLastStep: BigInt(step),
                // 一回限り：登録の完了で登録コードを無効にする。
                mfaEnrollCodeHash: null,
                mfaEnrollCodeExpiresAt: null,
                mfaEnrollCodeIssuedById: null,
              },
            });
            if (cas.count === 0) {
              // 理由を分ける：登録コードが消えていた（もう登録できない）か、同じ区間のコードの再利用か。
              const current = await tx.user.findUnique({
                where: { id: auth.user.id },
                select: { mfaEnrollCodeHash: true, totpEnrolledAt: true },
              });
              return current !== null &&
                current.mfaEnrollCodeHash === null &&
                current.totpEnrolledAt === null
                ? { kind: 'codeGone' as const }
                : { kind: 'reused' as const };
            }
            await deleteSession(tx, auth.session.idHash);
            await finishAttempt(tx, attempt, 'clear');
            const c = await insertSession(tx, {
              userId: auth.user.id,
              now,
              absoluteExpiresAt: auth.session.absoluteExpiresAt,
              mfaVerifiedAt: now,
              reauthAt: now,
            });
            await writeAudit(tx, auditCtx(req), {
              action: 'auth.mfa.enroll',
              result: 'success',
              actorUserId: auth.user.id,
              targetType: 'user',
              targetId: auth.user.id,
            });
            // 他の全管理者への通知の元（SEC-001）。
            await writeAdminEvent(tx, auditCtx(req), {
              event: 'mfa_enrolled',
              actorUserId: auth.user.id,
              targetUserId: auth.user.id,
            });
            return { kind: 'ok' as const, created: c };
          });
          if (outcome.kind === 'locked') {
            return rejectLockedAtSuccess(req, auth, 'auth.mfa.enroll', outcome.locked);
          }
          if (outcome.kind === 'codeGone') {
            await releaseAttempt(req, attempt); // 数えない結果（明示して返す）
            throw new AppError('MFA_ENROLLMENT_CODE_EXPIRED');
          }
          if (outcome.kind === 'reused') return fail('mfa_reused');
          attempt.settled = true;
          return respondWithSession(reply, {
            user: { ...auth.user, totpEnrolledAt: now },
            created: outcome.created,
          });
        });
      });
    },
  );

  // ---- #64 POST /auth/reauth ----
  app.post(
    '/auth/reauth',
    { config: { policy: { mode: 'session', states: ['ok'], roles: ['admin'] } } },
    async (req, reply): Promise<ReauthResponse> => {
      const auth = authOf(req);
      return gated(auth, async () => {
        const body = parseInput(totpCodeRequestSchema, req.body ?? {});
        return withAttempt(req, auth.user, async (attempt) => {
          const now = s.now();
          const row = await prisma.user.findUniqueOrThrow({
            where: { id: auth.user.id },
            select: { totpSecretEnc: true },
          });
          const checked = checkStoredTotp(
            auth.user.id,
            row.totpSecretEnc,
            body.code,
            now.getTime(),
          );
          const step = checked.step;
          const fail = (reason: string) =>
            failCredential(req, reply, auth, attempt, {
              action: 'auth.reauth',
              reason,
              error: 'MFA_CODE_INVALID',
            });
          if (step === null) return fail('mfa_invalid');

          const outcome = await prisma.$transaction(async (tx) => {
            const locked = await lockedForSuccess(tx, attempt.key);
            if (locked.locked) return { kind: 'locked' as const, locked };
            const cas = await tx.user.updateMany({
              where: {
                id: auth.user.id,
                totpEnrolledAt: { not: null },
                OR: [{ totpLastStep: null }, { totpLastStep: { lt: BigInt(step) } }],
                ...checked.guard,
              },
              data: { totpLastStep: BigInt(step), ...checked.upgrade },
            });
            if (cas.count === 0) return { kind: 'reused' as const };
            // 再認証の成功は第二要素の失敗回数を消さない（従来どおり）：確保した試行を返す。
            await finishAttempt(tx, attempt, 'refund');
            // セッション ID は変えない（API 4.1 #64）。
            await tx.session.updateMany({
              where: { idHash: auth.session.idHash },
              data: { reauthAt: now },
            });
            await writeAudit(tx, auditCtx(req), {
              action: 'auth.reauth',
              result: 'success',
              actorUserId: auth.user.id,
              targetType: 'user',
              targetId: auth.user.id,
            });
            return { kind: 'ok' as const };
          });
          if (outcome.kind === 'locked') {
            return rejectLockedAtSuccess(req, auth, 'auth.reauth', outcome.locked);
          }
          if (outcome.kind === 'reused') return fail('mfa_reused');
          attempt.settled = true;
          return {
            reauthExpiresAt: toJstIso(
              new Date(now.getTime() + SESSION_LIMITS.reauthValiditySeconds * 1_000),
            ),
          };
        });
      });
    },
  );
}
