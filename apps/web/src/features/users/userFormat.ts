import { hoursUntil } from '../../lib/datetime';
import { messages } from '../../messages';
import type { User } from '../../shared';

const m = messages.users;

export function roleLabel(role: User['role']): string {
  return m.role[role];
}

export function statusLabel(user: User): string {
  if (user.anonymizedAt) return m.status.anonymized;
  return user.isActive ? m.status.active : m.status.inactive;
}

export interface CellText {
  text: string;
  /** 警告の記号（⚠）を付けて強調する */
  warn?: boolean;
}

/** 列「パスワード」（設計 7.14）：設定済み／変更待ち（あと N 時間）／期限切れ ⚠ */
export function passwordCell(user: User, now: number = Date.now()): CellText {
  if (!user.isActive) return { text: m.password.none };
  if (!user.mustChangePassword) return { text: m.password.set };
  if (user.initialPasswordExpiresAt && hoursUntil(user.initialPasswordExpiresAt, now) > 0) {
    return { text: m.password.pending(hoursUntil(user.initialPasswordExpiresAt, now)) };
  }
  return { text: m.password.expired, warn: true };
}

/** 列「多要素認証」：管理者のみ。未登録は登録コードの期限も示す（v0.3） */
export function mfaCell(user: User, now: number = Date.now()): CellText {
  if (user.role !== 'admin' || !user.isActive) return { text: m.mfa.none };
  if (user.mfaEnrolled) return { text: m.mfa.enrolled };
  const expires = user.mfaEnrollCodeExpiresAt;
  if (expires) {
    const hours = hoursUntil(expires, now);
    if (hours > 0) return { text: m.mfa.codeLeft(hours) };
    return { text: m.mfa.codeExpired, warn: true };
  }
  return { text: m.mfa.notEnrolled };
}
