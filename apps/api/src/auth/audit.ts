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
import { logSecurityEvent, securityEventsOf, type EventLog } from './security-log.js';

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
  /** 監査ログの写しとセキュリティ事象を出すロガー（要求のロガー）。渡さなければ出さない（SEC-006・SEC-012）。 */
  log?: EventLog;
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
  /** 対象の利用者の権限。ログ専用で DB には保存しない（管理者のロックを区別する。ADR-011 決定 5）。 */
  targetRole?: string;
}

/** 要求から監査の文脈を作る。IP の記録は AUDIT_LOG_IP で切り替える（Q-07）。 */
export function auditContextOf(req: FastifyRequest, auditLogIp: boolean): AuditContext {
  return { requestId: req.id, ip: auditLogIp ? req.ip : undefined, log: req.log };
}

export async function writeAudit(db: Db, ctx: AuditContext, entry: AuditEntry): Promise<void> {
  const redacted =
    entry.detail === undefined || entry.detail === null
      ? undefined
      : (redact(entry.detail) as Record<string, unknown>);
  const detail = redacted as Prisma.InputJsonValue | undefined;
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
  mirrorAudit(ctx, entry, redacted);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 値が固定の語彙（自由入力でない）の文字列を持つ詳細のキー。 */
const FIXED_VOCABULARY_KEYS = new Set(['event', 'source']);

/**
 * 写しに出す detail：数・真偽・UUID 形式の文字列（ID）・固定語彙のキーの文字列だけ。配列は件数に、
 * 入れ子の項目と、それ以外の文字列（本文・名前・ファイル名・検索語）は出さない。
 */
export function mirrorDetailOf(detail: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (typeof value === 'number' || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'string') {
      if (UUID_RE.test(value) || FIXED_VOCABULARY_KEYS.has(key)) out[key] = value;
    } else if (Array.isArray(value)) out[`${key}Count`] = value.length;
  }
  return out;
}

/**
 * 監査ログの写し（`audit`）と、警報の元になる事象（`securityEvent`）を構造化ログに出す（ADR-007・SEC-006・SEC-012）。
 * DB への書き込みの直後に出す。トランザクションの途中で呼ぶので、後の処理の失敗で巻き戻ると、ログだけ残ることがある
 * （正は DB。警報は多めに出る側に倒れるので許容する）。ログの失敗で操作は止めない。
 *
 * 写しに出すのは action・結果・ID・件数・真偽だけ。自由入力の文（お知らせの本文・名前・ファイル名・検索語など）は出さない
 * （app のロググループは閲覧権限の範囲が広い。正本は DB の audit_logs。SEC-113・RV7-009）。
 */
function mirrorAudit(
  ctx: AuditContext,
  entry: AuditEntry,
  detail: Record<string, unknown> | undefined,
): void {
  const log = ctx.log;
  if (log === undefined) return;
  try {
    log.info(
      {
        audit: {
          action: entry.action,
          result: entry.result,
          actorUserId: entry.actorUserId ?? null,
          targetType: entry.targetType ?? null,
          targetId: entry.targetId ?? null,
          reasonCode: entry.reasonCode ?? null,
          ...(detail === undefined ? {} : { detail: mirrorDetailOf(detail) }),
        },
      },
      'audit',
    );
    for (const { event, fields } of securityEventsOf({ ...entry, detail })) {
      logSecurityEvent(log, event, fields);
    }
  } catch {
    // ログの出力の失敗は無視する（DB への記録が主）。
  }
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
