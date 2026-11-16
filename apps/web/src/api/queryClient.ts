import { focusManager, onlineManager, QueryClient } from '@tanstack/react-query';
import { runInBackground } from './client';
import { POLL_INTERVAL_MS } from '../shared';
import { isApiError } from './problem';

/** 4xx は再試行しても結果が変わらないので再試行しない。通信断・5xx は1回だけ。 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (isApiError(error) && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}

/**
 * 変更確認（GET /sync、ADR-005）など、20秒ごとに取り直すクエリの共通オプション。
 * 裏のタブでは止める（refetchIntervalInBackground: false）。表に戻ったら即時に1回取る（refetchOnWindowFocus）。
 * 連続失敗時は間隔を延ばす（20秒 → 最大60秒）。
 */
export const pollingOptions = {
  refetchInterval: (query: { state: { fetchFailureCount: number } }): number =>
    Math.min(POLL_INTERVAL_MS * (1 + query.state.fetchFailureCount), 60_000),
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: true,
  staleTime: 0,
} as const;

/**
 * 焦点・再接続で起きる取り直しを、背景の要求にする（操作に数えない。RV4-001）。
 * 取り直しは、これらの通知を受けた呼び出しの中で同期的に始まるため、その間だけ印を立てる。
 */
export function installBackgroundRefetchHooks(): void {
  focusManager.setEventListener((handleFocus) => {
    if (typeof window === 'undefined') return undefined;
    const onChange = () => runInBackground(() => handleFocus());
    window.addEventListener('visibilitychange', onChange, false);
    window.addEventListener('focus', onChange, false);
    return () => {
      window.removeEventListener('visibilitychange', onChange);
      window.removeEventListener('focus', onChange);
    };
  });
  onlineManager.setEventListener((setOnline) => {
    if (typeof window === 'undefined') return undefined;
    const online = () => runInBackground(() => setOnline(true));
    const offline = () => setOnline(false);
    window.addEventListener('online', online, false);
    window.addEventListener('offline', offline, false);
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
    };
  });
}

export function createQueryClient(): QueryClient {
  installBackgroundRefetchHooks();
  return new QueryClient({
    defaultOptions: {
      queries: {
        // 画面の切り替えで毎回取り直さない程度の鮮度。最新化は 20 秒のポーリングが担う。
        staleTime: 10_000,
        gcTime: 5 * 60_000,
        retry: shouldRetry,
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
      // 更新系は自動で再送しない（二重実行を避ける。冪等キーなし：詳細設計 API 2.1）。
      mutations: { retry: false },
    },
  });
}
