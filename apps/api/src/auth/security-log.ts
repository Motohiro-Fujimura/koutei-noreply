/**
 * セキュリティ事象の構造化ログ（ADR-007、SEC-006・SEC-012・SEC-055 ③・SEC-062、ADR-011 決定 5）。
 *
 * アプリはメールを送らない。事象は構造化ログ（標準出力 → CloudWatch Logs）に `securityEvent` 付きで出し、
 * CloudWatch のメトリクスフィルターが数え、アラーム → SNS で運用担当者と全管理者に定型の文で知らせる。
 * 通知の本文にはログの内容を含めない（SEC-027）。ここでは、アラームの条件に使う `securityEvent` の名前と、
 * 調査に使う最小限の項目（利用者 ID・件数など）だけを出す。パスワード・コード・名前・本文は出さない。
 *
 * あわせて、監査ログ（audit_logs）の写しを `audit` 付きで出す（SEC-012：DB の改ざんとの突き合わせ。
 * 別のロググループへ振り分けるのは基盤の設定）。DB への書き込みが主で、ログの出力は補助（失敗しても操作は止めない）。
 */
import type { SecurityLogEvent } from '@app/shared';

/** ログの出力先（pino の最小の形。要求のロガー req.log でも、アプリのロガーでもよい）。 */
export interface EventLog {
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

/** 調査に使ってよい項目だけ。値は数・短い文字列・ID に限る。 */
export type SecurityEventFields = Record<string, string | number | boolean | null | undefined>;

export function logSecurityEvent(
  log: EventLog,
  event: SecurityLogEvent,
  fields: SecurityEventFields = {},
): void {
  // 警報の対象なので warn（info の通常ログと区別して数えやすくする）。
  log.warn({ securityEvent: event, ...fields }, `security event: ${event}`);
}

/** 監査ログの1件から、警報の元になる事象を取り出すための入力（保存しない項目 targetRole を含む）。 */
export interface AuditForEvents {
  action: string;
  result: 'success' | 'failure';
  actorUserId?: string | null | undefined;
  targetId?: string | null | undefined;
  reasonCode?: string | null | undefined;
  detail?: Record<string, unknown> | null | undefined;
  /** 対象の利用者の権限（ログ専用。DB には保存しない）。管理者のロックを区別するため（ADR-011 決定 5）。 */
  targetRole?: string | undefined;
}

const AUTH_FAILURE_ACTIONS = new Set([
  'auth.login',
  'auth.mfa.verify',
  'auth.mfa.enroll',
  'auth.reauth',
  'auth.password.change',
]);

/**
 * 監査ログの内容から、警報にする事象を決める。
 *  - ロックの確定（5回目の失敗）：account_locked。対象が管理者なら admin_account_locked も（ロックの悪用の警報。SEC-005・ADR-011）。
 *  - ロック中の ID への試行：locked_attempt（接続元ごとの回数制限の手前の兆候）。
 *  - 第二要素・再認証の誤り：mfa_failure・reauth_failure。パスワードを知る者による第二要素の推測の兆候（SEC-006）。
 *  - 管理者に関わる事象（security.admin_event）：admin_event（SEC-001。他の全管理者への通知の元）。
 *  - CSV の出力：csv_export（件数。しきい値の警報は出力の処理で判定する）。
 */
export function securityEventsOf(
  e: AuditForEvents,
): { event: SecurityLogEvent; fields: SecurityEventFields }[] {
  const out: { event: SecurityLogEvent; fields: SecurityEventFields }[] = [];
  const base: SecurityEventFields = {
    action: e.action,
    userId: e.actorUserId ?? e.targetId ?? null,
  };
  if (e.action === 'security.admin_event') {
    const kind = e.detail?.['event'];
    out.push({
      event: 'admin_event',
      fields: { adminEvent: typeof kind === 'string' ? kind : null, targetUserId: e.targetId },
    });
  }
  if (e.result === 'failure' && AUTH_FAILURE_ACTIONS.has(e.action)) {
    const fields = { ...base, role: e.targetRole ?? null };
    if (e.reasonCode === 'locked') {
      out.push({ event: 'locked_attempt', fields });
    } else {
      if (e.detail?.['lockedNow'] === true) {
        out.push({ event: 'account_locked', fields });
        if (e.targetRole === 'admin') out.push({ event: 'admin_account_locked', fields });
      }
      if (e.action === 'auth.mfa.verify' || e.action === 'auth.mfa.enroll') {
        out.push({ event: 'mfa_failure', fields });
      } else if (e.action === 'auth.reauth') {
        out.push({ event: 'reauth_failure', fields });
      }
    }
  }
  if (e.action === 'csv.export' && e.result === 'success') {
    const rows = e.detail?.['rowCount'];
    out.push({
      event: 'csv_export',
      fields: { userId: e.actorUserId ?? null, rowCount: typeof rows === 'number' ? rows : null },
    });
  }
  return out;
}
