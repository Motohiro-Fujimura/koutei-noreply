import { describe, expect, it } from 'vitest';
import { sessionSchema } from '@app/shared';
import { sha256 } from './crypto.js';
import {
  clearSessionCookieValue,
  deriveState,
  idleExpiresAt,
  isReauthFresh,
  judgeSession,
  newAbsoluteExpiry,
  parseSessionCookie,
  sessionCookieValue,
  toSessionDto,
  type AuthSession,
  type AuthUser,
} from './sessions.js';

const T0 = new Date('2026-11-15T00:00:00Z');
const min = (n: number) => n * 60_000;
const at = (offsetMs: number) => new Date(T0.getTime() + offsetMs);

const member: AuthUser = {
  id: 'u1',
  loginId: 'taro',
  displayName: '太郎',
  role: 'member',
  isActive: true,
  mustChangePassword: false,
  initialPasswordExpiresAt: null,
  totpEnrolledAt: null,
};
const admin: AuthUser = { ...member, role: 'admin', totpEnrolledAt: T0 };

function session(over: Partial<AuthSession> = {}): AuthSession {
  return {
    idHash: sha256('x'),
    csrfToken: 'csrf',
    createdAt: T0,
    lastActivityAt: T0,
    absoluteExpiresAt: at(12 * 60 * min(1)),
    mfaVerifiedAt: null,
    reauthAt: null,
    ...over,
  };
}

describe('セッションの状態（API 2.7）', () => {
  it.each<[string, AuthUser, Partial<AuthSession>, string]>([
    ['担当者', member, {}, 'ok'],
    [
      '初期パスワードの担当者',
      { ...member, mustChangePassword: true },
      {},
      'password_change_required',
    ],
    ['登録済みの管理者（未確認）', admin, {}, 'mfa_verification_required'],
    ['登録済みの管理者（確認済み）', admin, { mfaVerifiedAt: T0 }, 'ok'],
    // 登録済みの管理者は「第二要素の確認 → パスワード変更」の順
    [
      '登録済み・初期パスワード・未確認',
      { ...admin, mustChangePassword: true },
      {},
      'mfa_verification_required',
    ],
    [
      '登録済み・初期パスワード・確認済み',
      { ...admin, mustChangePassword: true },
      { mfaVerifiedAt: T0 },
      'password_change_required',
    ],
    // 未登録の管理者は「パスワード変更 → 第二要素の登録」の順
    [
      '未登録・初期パスワード',
      { ...admin, totpEnrolledAt: null, mustChangePassword: true },
      {},
      'password_change_required',
    ],
    ['未登録の管理者', { ...admin, totpEnrolledAt: null }, {}, 'mfa_enrollment_required'],
    ['閲覧者', { ...member, role: 'viewer' }, {}, 'ok'],
  ])('%s → %s', (_n, user, over, expected) => {
    expect(deriveState(user, session(over))).toBe(expected);
  });
});

describe('セッションの失効（API 2.7 の「失効」の行）', () => {
  it('無操作60分：59分59秒は有効、60分で失効（境界）', () => {
    expect(judgeSession(member, session(), at(min(60) - 1_000)).valid).toBe(true);
    expect(judgeSession(member, session(), at(min(60)))).toEqual({
      valid: false,
      reason: 'expired',
    });
  });

  it('絶対期限（12時間）：直前は有効、期限で失効。操作を続けていても延びない', () => {
    const s = session({ lastActivityAt: at(min(12 * 60) - 1_000) });
    expect(judgeSession(member, s, at(min(12 * 60) - 1_000)).valid).toBe(true);
    expect(judgeSession(member, s, at(min(12 * 60)))).toEqual({ valid: false, reason: 'expired' });
  });

  it('制限状態のまま15分で失効。ok の状態には当たらない', () => {
    const restricted = { ...member, mustChangePassword: true };
    expect(judgeSession(restricted, session(), at(min(15) - 1_000)).valid).toBe(true);
    expect(judgeSession(restricted, session({ lastActivityAt: at(min(14)) }), at(min(15)))).toEqual(
      {
        valid: false,
        reason: 'expired',
      },
    );
    expect(judgeSession(member, session({ lastActivityAt: at(min(30)) }), at(min(31))).valid).toBe(
      true,
    );
  });

  it('無効化された利用者は失効', () => {
    expect(judgeSession({ ...member, isActive: false }, session(), T0)).toEqual({
      valid: false,
      reason: 'user_disabled',
    });
  });

  it('初期パスワードの期限切れ（must_change_password のままで期限を過ぎた）', () => {
    const u = { ...member, mustChangePassword: true, initialPasswordExpiresAt: at(min(10)) };
    expect(judgeSession(u, session(), at(min(10) - 1)).valid).toBe(true);
    expect(judgeSession(u, session(), at(min(10)))).toEqual({
      valid: false,
      reason: 'initial_password_expired',
    });
    // パスワードを変えた後（must_change_password が false）は期限を見ない
    expect(
      judgeSession(
        { ...u, mustChangePassword: false, initialPasswordExpiresAt: null },
        session(),
        at(min(10)),
      ).valid,
    ).toBe(true);
  });

  it('有効なら状態を返す', () => {
    expect(judgeSession(admin, session(), T0)).toEqual({
      valid: true,
      state: 'mfa_verification_required',
    });
  });
});

describe('期限の表示・再認証', () => {
  it('idleExpiresAt：ok は最後の操作の60分後、制限状態は作成から15分', () => {
    const s = session({ createdAt: T0, lastActivityAt: at(min(5)) });
    expect(idleExpiresAt(s, 'ok')).toEqual(at(min(65)));
    expect(idleExpiresAt(s, 'password_change_required')).toEqual(at(min(15)));
  });

  it('再認証は直近5分以内だけ有効（境界）', () => {
    expect(isReauthFresh(session(), T0)).toBe(false);
    const s = session({ reauthAt: T0 });
    expect(isReauthFresh(s, at(min(5) - 1))).toBe(true);
    expect(isReauthFresh(s, at(min(5)))).toBe(false);
  });

  it('絶対期限は作成から12時間', () => {
    expect(newAbsoluteExpiry(T0)).toEqual(at(min(720)));
  });
});

describe('Cookie（__Host-sid。API 2.1）', () => {
  const id = 'A'.repeat(43);

  it('Set-Cookie：HttpOnly・Secure・SameSite=Lax・Path=/、Domain なし（__Host- の条件）', () => {
    const c = sessionCookieValue(id);
    expect(c).toBe(`__Host-sid=${id}; Path=/; HttpOnly; Secure; SameSite=Lax`);
    expect(c).not.toMatch(/Domain/i);
    expect(clearSessionCookieValue()).toMatch(/^__Host-sid=; .*Max-Age=0$/);
  });

  it('Cookie ヘッダーから ID を取り出す。ほかの Cookie と混ざっていても、形式違いは無いものとする', () => {
    expect(parseSessionCookie(`a=1; __Host-sid=${id}; b=2`)).toBe(id);
    expect(parseSessionCookie(undefined)).toBeNull();
    expect(parseSessionCookie('a=1')).toBeNull();
    expect(parseSessionCookie(`__Host-sid=${id}x`)).toBeNull(); // 長さ違い
    expect(parseSessionCookie('__Host-sid=short')).toBeNull();
    expect(parseSessionCookie(`__Host-sid=${'!'.repeat(43)}`)).toBeNull();
    expect(parseSessionCookie(`sid=${id}`)).toBeNull(); // 名前違い（接頭辞なし）
    expect(parseSessionCookie(`x__Host-sid=${id}`)).toBeNull();
  });
});

describe('Session の応答（API 4.1 #1）', () => {
  it('日本時間のオフセット付きで、設計の形（sessionSchema）に合う', () => {
    const s = session();
    const dto = toSessionDto({ user: member, session: s, state: 'ok', cursor: 42 });
    expect(sessionSchema.parse(dto)).toEqual({
      user: { id: 'u1', loginId: 'taro', displayName: '太郎', role: 'member' },
      state: 'ok',
      csrfToken: 'csrf',
      idleTimeoutSeconds: 3600,
      idleExpiresAt: '2026-11-15T10:00:00+09:00',
      absoluteExpiresAt: '2026-11-15T21:00:00+09:00',
      cursor: 42,
    });
  });
});
