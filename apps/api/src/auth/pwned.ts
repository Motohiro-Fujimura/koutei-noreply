/**
 * 漏えい済みパスワードの照会（Pwned Passwords の範囲照会。k-匿名性。ADR-003、Q-06、SEC-020）。
 *  - 送るのは SHA-1 の先頭5文字だけ。パスワードもハッシュ全体も外に出ない。
 *  - 応答の大きさをそろえる指定（Add-Padding: true）を付ける。件数 0 の埋め草の行は無視する。
 *  - 2秒で打ち切る。失敗・時間切れは「漏えいなし」として扱い（同梱の一覧だけで判定して認める）、警告ログを残す。
 *  - 環境変数で無効にできる（発注者が外部への問い合わせを不可とした場合）。
 */
import { createHash } from 'node:crypto';
import type { Logger } from 'pino';

export const PWNED_TIMEOUT_MS = 2_000;

export type PwnedChecker = (password: string) => Promise<boolean>;

export function createPwnedChecker(options: {
  enabled: boolean;
  baseUrl: string;
  logger: Pick<Logger, 'warn'>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): PwnedChecker {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PWNED_TIMEOUT_MS;

  return async (password) => {
    if (!options.enabled) return false;
    const digest = createHash('sha1').update(password.normalize('NFKC'), 'utf8').digest('hex');
    const prefix = digest.slice(0, 5).toUpperCase();
    const suffix = digest.slice(5).toUpperCase();
    try {
      const res = await doFetch(`${options.baseUrl}${prefix}`, {
        headers: { 'Add-Padding': 'true', 'User-Agent': 'process-management-password-check' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`pwned passwords responded ${res.status}`);
      const body = await res.text();
      for (const line of body.split(/\r?\n/)) {
        const [hashSuffix, count] = line.trim().split(':');
        if (hashSuffix === suffix && Number(count) > 0) return true;
      }
      return false;
    } catch (err) {
      // 照会の失敗でログインや初回のパスワード変更ができなくならないよう、認める。値（ハッシュの一部）は出さない。
      options.logger.warn(
        // securityEvent：失敗の件数をメトリクスにして、続くときに気づけるようにする（SEC-055 ③）。
        {
          securityEvent: 'pwned_check_failed',
          errorName: err instanceof Error ? err.name : 'unknown',
        },
        'pwned passwords check failed; falling back to the bundled list only',
      );
      return false;
    }
  };
}
