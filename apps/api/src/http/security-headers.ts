/**
 * セキュリティヘッダー（基本設計 DES-023・11章、SEC-018・SEC-092 ②・SEC-122）。すべての応答に付ける
 * （JSON・エラー・画面の HTML・資産のどれにも。API が画面を配信するため。web-static.ts）。
 *
 * CSP（Content-Security-Policy）の値は `@app/shared` の `CONTENT_SECURITY_POLICY`（画面側の確認スクリプトと同じ唯一の定義）。
 * 既定はすべて拒否（default-src 'none'）で、画面が動くために要る取得元だけを明示する。
 * 誤りで画面が動かなくなる場合に備え、CSP_REPORT_ONLY=true で Content-Security-Policy-Report-Only
 * （拒否せず、ブラウザのコンソールに出すだけ）に切り替えられる。ただし本番では一時的な措置のため、
 * 起動時に warn と securityEvent（csp_report_only）を出す（戻し忘れに気づくため。RV7-012）。
 */
import { CONTENT_SECURITY_POLICY } from '@app/shared';
import { logSecurityEvent, type EventLog } from '../auth/security-log.js';

export const CSP_VALUE: string = CONTENT_SECURITY_POLICY;

/** HSTS は本番だけ（開発の http://localhost にブラウザが https を強制しないように）。1年・サブドメインを含む。 */
export const HSTS_VALUE = 'max-age=31536000; includeSubDomains';

export interface SecurityHeaderOptions {
  production: boolean;
  cspReportOnly: boolean;
}

export function securityHeaders(options: SecurityHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    [options.cspReportOnly ? 'content-security-policy-report-only' : 'content-security-policy']:
      CSP_VALUE,
    // frame-ancestors に対応しない古いブラウザ向け。
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    // 使わない機能（カメラ・位置情報など）をブラウザに許さない。
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  };
  if (options.production) headers['strict-transport-security'] = HSTS_VALUE;
  return headers;
}

/** 本番で CSP が報告だけのまま起動したら、warn と securityEvent を出す。出したら true。 */
export function warnIfCspReportOnlyInProduction(
  config: { nodeEnv: string; cspReportOnly: boolean },
  log: EventLog,
): boolean {
  if (config.nodeEnv !== 'production' || !config.cspReportOnly) return false;
  logSecurityEvent(log, 'csp_report_only', {});
  return true;
}
