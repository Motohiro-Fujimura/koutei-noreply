/**
 * 監査ログ（audit_logs。データ編 2.2.13・2.11、NFR-012）。
 *  - 対象の更新と同じトランザクションで書く（記録のない操作を残さない）。ログインの失敗だけは単独。
 *  - detail には秘密の値・パスワード・コードを入れない。書く前に共有の redact() を通す（二重の防御）。
 *  - ログイン失敗の識別子（SEC-013）：存在する ID は利用者 ID（target_id）だけ、存在しない ID は
 *    login_throttles と同じ HMAC だけを attempted_login_id に残す。入力された ID の平文は残さない。
 */
import type { FastifyRequest } from 'fastify';
import { redact } from '@app/shared';
import type { Prisma } from '../db/client.js';
import type { Db } from './sessions.js';

export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.logout',
  'auth.password.change',
  'auth.password.reset',
  'auth.mfa.enroll',
  'auth.mfa.verify',
  'auth.mfa.reset',
  'auth.mfa.enroll_code.issue',
  'auth.reauth',
  'security.admin_event',
  'user.create',
  'user.update',
  'user.deactivate',
  'user.activate',
  'user.anonymize',
  // プロジェクトと閲覧範囲の変更（任意の追加。データ編 2.11）
  'project.create',
  'project.update',
  'project.archive',
  'project.restore',
  'project.member.add',
  'project.member.remove',
  // 設定の変更（NFR-012）
  'settings.status.create',
  'settings.status.update',
  'settings.status.reorder',
  'settings.status.delete',
  'settings.status.replace',
  'settings.category.create',
  'settings.category.update',
  'settings.category.reorder',
  'settings.category.delete',
  'settings.category.replace',
  'settings.due_soon_days.update',
  'notice.create',
  'notice.update',
  // CSV の出力・取り込み（データ編 2.11。NFR-012・情報の持ち出しの把握）
  'csv.export',
  'csv.import.validate',
  'csv.import.commit',
  // 運用担当者が DB の関数（ops_reset_mfa）で行う第二要素の初期化。アプリは書かない（警報の条件から漏らさないための一覧）。
  'ops.reset_mfa',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** 他の全管理者に知らせる事象（security.admin_event の detail.event。API 4.2）。 */
export type AdminEvent =
  | 'admin_created'
  | 'admin_promoted'
  | 'mfa_enrolled'
  | 'mfa_reset'
  | 'admin_password_reset'
  | 'admin_deactivated'
  | 'admin_reactivated';

export interface AuditContext {
  requestId: string;
  /** 接続元 IP。AUDIT_LOG_IP=off のときは undefined にして渡す。 */
  ip: string | undefined;
}

/** audit_logs.target_type（varchar(30)）に入れる対象の種類。 */
export type AuditTargetType =
  'user' | 'session' | 'project' | 'status' | 'category' | 'setting' | 'notice' | 'csv_import';

export interface AuditEntry {
  action: AuditAction;
  result: 'success' | 'failure';
  actorUserId?: string | null;
  /** ログイン失敗で、存在しない ID の HMAC（16進 64 文字）。 */
  attemptedLoginKey?: string | null;
  targetType?: AuditTargetType | null;
  targetId?: string | null;
  reasonCode?: string | null;
  detail?: Record<string, unknown> | null;
}

/** 要求から監査の文脈を作る。IP の記録は AUDIT_LOG_IP で切り替える（Q-07）。 */
export function auditContextOf(req: FastifyRequest, auditLogIp: boolean): AuditContext {
  return { requestId: req.id, ip: auditLogIp ? req.ip : undefined };
}

export async function writeAudit(db: Db, ctx: AuditContext, entry: AuditEntry): Promise<void> {
  const detail =
    entry.detail === undefined || entry.detail === null
      ? undefined
      : (redact(entry.detail) as Prisma.InputJsonValue);
  await db.auditLog.create({
    data: {
      action: entry.action,
      result: entry.result,
      actorUserId: entry.actorUserId ?? null,
      attemptedLoginId: entry.attemptedLoginKey ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      reasonCode: entry.reasonCode ?? null,
      ...(detail === undefined ? {} : { detail }),
      ipAddress: ctx.ip ?? null,
      requestId: ctx.requestId,
    },
  });
}

/** 他の全管理者への通知の元になる記録（ダッシュボードの securityEvents・アラート。SEC-001）。 */
export async function writeAdminEvent(
  db: Db,
  ctx: AuditContext,
  p: { event: AdminEvent; actorUserId: string | null; targetUserId: string },
): Promise<void> {
  await writeAudit(db, ctx, {
    action: 'security.admin_event',
    result: 'success',
    actorUserId: p.actorUserId,
    targetType: 'user',
    targetId: p.targetUserId,
    detail: { event: p.event },
  });
}
