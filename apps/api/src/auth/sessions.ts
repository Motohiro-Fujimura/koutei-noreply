/**
 * サーバー側セッション（ADR-003、データ編 2.2.2、API 2.1・2.7）。
 *  - セッション ID（256 bit の乱数）は Cookie にだけ持ち、DB には SHA-256 のハッシュだけを保存する。
 *  - 状態（ok・各制限状態）と失効は、毎回 DB の値から計算する（画面の送る値を信じない。NFR-010）。
 */
import type { Prisma, PrismaClient } from '../db/client.js';
import {
  SESSION_LIMITS,
  toJstIso,
  type Session,
  type SessionState,
  type UserRole,
} from '@app/shared';
import { randomToken, sha256, type Bytes } from './crypto.js';

/** 読み取り・書き込みの両方に使える DB の窓口（通常の接続とトランザクションの両方）。 */
export type Db = PrismaClient | Prisma.TransactionClient;

export const SESSION_COOKIE = '__Host-sid';
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** 状態の判定に必要な利用者の列（秘密の列は含めない）。 */
export interface AuthUser {
  id: string;
  loginId: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  mustChangePassword: boolean;
  initialPasswordExpiresAt: Date | null;
  totpEnrolledAt: Date | null;
}

export interface AuthSession {
  idHash: Bytes;
  csrfToken: string;
  createdAt: Date;
  lastActivityAt: Date;
  absoluteExpiresAt: Date;
  mfaVerifiedAt: Date | null;
  reauthAt: Date | null;
}

export interface AuthContext {
  user: AuthUser;
  session: AuthSession;
  state: SessionState;
}

export const AUTH_USER_SELECT = {
  id: true,
  loginId: true,
  displayName: true,
  role: true,
  isActive: true,
  mustChangePassword: true,
  initialPasswordExpiresAt: true,
  totpEnrolledAt: true,
} as const satisfies Prisma.UserSelect;

// ---- Cookie ----

/** Cookie ヘッダーからセッション ID を取り出す。形式が違うものは無いものとして扱う。 */
export function parseSessionCookie(header: string | undefined): string | null {
  if (header === undefined) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    return SESSION_ID_PATTERN.test(value) ? value : null;
  }
  return null;
}

/**
 * Set-Cookie の値。`__Host-` 接頭辞のため Secure・Path=/・Domain なしが必須（API 2.1）。
 * 有効期限は付けない（ブラウザを閉じれば消える。失効はサーバーが判定する）。
 */
export function sessionCookieValue(rawId: string): string {
  return `${SESSION_COOKIE}=${rawId}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function clearSessionCookieValue(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

// ---- 状態・失効の判定（純粋関数） ----

/** セッションの状態（API 2.7。優先順位は上から）。 */
export function deriveState(user: AuthUser, session: AuthSession): SessionState {
  if (user.role === 'admin' && user.totpEnrolledAt !== null && session.mfaVerifiedAt === null) {
    return 'mfa_verification_required';
  }
  if (user.mustChangePassword) return 'password_change_required';
  if (user.role === 'admin' && user.totpEnrolledAt === null) return 'mfa_enrollment_required';
  return 'ok';
}

export type SessionVerdict =
  | { valid: true; state: SessionState }
  | { valid: false; reason: 'expired' | 'user_disabled' | 'initial_password_expired' };

const sec = (n: number): number => n * 1_000;

/** 失効の判定（API 2.7 の表の「失効」の行）。 */
export function judgeSession(user: AuthUser, session: AuthSession, now: Date): SessionVerdict {
  const t = now.getTime();
  if (t >= session.absoluteExpiresAt.getTime()) return { valid: false, reason: 'expired' };
  if (t - session.lastActivityAt.getTime() >= sec(SESSION_LIMITS.idleTimeoutSeconds)) {
    return { valid: false, reason: 'expired' };
  }
  if (!user.isActive) return { valid: false, reason: 'user_disabled' };
  if (
    user.mustChangePassword &&
    user.initialPasswordExpiresAt !== null &&
    t >= user.initialPasswordExpiresAt.getTime()
  ) {
    return { valid: false, reason: 'initial_password_expired' };
  }
  const state = deriveState(user, session);
  // 制限状態のまま15分たったら失効（各段階の完了でセッションを再発行するので、段階ごとの15分）。
  if (
    state !== 'ok' &&
    t - session.createdAt.getTime() >= sec(SESSION_LIMITS.restrictedTimeoutSeconds)
  ) {
    return { valid: false, reason: 'expired' };
  }
  return { valid: true, state };
}

/** 無操作で失効する時刻。制限状態では15分の期限（API 4.1 #1）。 */
export function idleExpiresAt(session: AuthSession, state: SessionState): Date {
  const idle = session.lastActivityAt.getTime() + sec(SESSION_LIMITS.idleTimeoutSeconds);
  if (state === 'ok') return new Date(idle);
  const restricted = session.createdAt.getTime() + sec(SESSION_LIMITS.restrictedTimeoutSeconds);
  return new Date(Math.min(idle, restricted));
}

/** 重要な管理操作の再認証が有効か（直近5分以内。SEC-007）。 */
export function isReauthFresh(session: AuthSession, now: Date): boolean {
  return (
    session.reauthAt !== null &&
    now.getTime() - session.reauthAt.getTime() < sec(SESSION_LIMITS.reauthValiditySeconds)
  );
}

// ---- DB ----

export interface LoadedSession {
  user: AuthUser;
  session: AuthSession;
}

export async function loadSession(db: Db, rawId: string): Promise<LoadedSession | null> {
  const row = await db.session.findUnique({
    where: { idHash: sha256(rawId) },
    select: {
      csrfToken: true,
      createdAt: true,
      lastActivityAt: true,
      absoluteExpiresAt: true,
      mfaVerifiedAt: true,
      reauthAt: true,
      user: { select: AUTH_USER_SELECT },
    },
  });
  if (row === null) return null;
  const { user, ...rest } = row;
  return { user, session: { ...rest, idHash: sha256(rawId) } };
}

export interface NewSession {
  rawId: string;
  session: AuthSession;
}

/** 新しいセッションを作る。ID と CSRF トークンは新しい乱数（固定化の防止。API 2.1）。 */
export async function insertSession(
  db: Db,
  params: {
    userId: string;
    now: Date;
    absoluteExpiresAt: Date;
    mfaVerifiedAt: Date | null;
    reauthAt: Date | null;
  },
): Promise<NewSession> {
  const rawId = randomToken(32);
  const session: AuthSession = {
    idHash: sha256(rawId),
    csrfToken: randomToken(32),
    createdAt: params.now,
    lastActivityAt: params.now,
    absoluteExpiresAt: params.absoluteExpiresAt,
    mfaVerifiedAt: params.mfaVerifiedAt,
    reauthAt: params.reauthAt,
  };
  await db.session.create({ data: { ...session, userId: params.userId } });
  return { rawId, session };
}

/** ログイン直後のセッション：絶対期限は作成から12時間。 */
export function newAbsoluteExpiry(now: Date): Date {
  return new Date(now.getTime() + sec(SESSION_LIMITS.absoluteTimeoutSeconds));
}

export async function deleteSession(db: Db, idHash: Bytes): Promise<void> {
  await db.session.deleteMany({ where: { idHash } });
}

export async function deleteUserSessions(db: Db, userId: string): Promise<number> {
  const r = await db.session.deleteMany({ where: { userId } });
  return r.count;
}

/**
 * 「操作」に数える要求で最後の操作の時刻を更新する（API 2.1）。
 * `always` は間引かず必ず更新（GET /auth/session。ログイン期限の予告の［続ける］）、
 * `throttled` は前回から60秒以上たったときだけ更新（書き込みを減らす）。
 */
export async function touchSession(
  db: Db,
  session: AuthSession,
  now: Date,
  mode: 'always' | 'throttled',
): Promise<Date> {
  if (mode === 'throttled') {
    const age = now.getTime() - session.lastActivityAt.getTime();
    if (age < sec(SESSION_LIMITS.activityUpdateIntervalSeconds)) return session.lastActivityAt;
  }
  await db.session.updateMany({
    where: { idHash: session.idHash },
    data: { lastActivityAt: now },
  });
  return now;
}

/** 変更確認の起点（DES-061）。データを読む前の最新の変更番号。 */
export async function readCursor(db: Db): Promise<number> {
  const rows = await db.$queryRaw<{ cursor: bigint }[]>`SELECT current_change_no() AS cursor`;
  return Number(rows[0]?.cursor ?? 0n);
}

/** API の Session（#1）。 */
export function toSessionDto(p: {
  user: AuthUser;
  session: AuthSession;
  state: SessionState;
  cursor: number;
}): Session {
  return {
    user: {
      id: p.user.id,
      loginId: p.user.loginId,
      displayName: p.user.displayName,
      role: p.user.role,
    },
    state: p.state,
    csrfToken: p.session.csrfToken,
    idleTimeoutSeconds: SESSION_LIMITS.idleTimeoutSeconds,
    idleExpiresAt: toJstIso(idleExpiresAt(p.session, p.state)),
    absoluteExpiresAt: toJstIso(p.session.absoluteExpiresAt),
    cursor: p.cursor,
  };
}
