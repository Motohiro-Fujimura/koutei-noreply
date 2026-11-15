import { useQuery, type QueryClient } from '@tanstack/react-query';
import type { Session } from '../shared';
import { fetchSession } from './client';
import { setCsrfToken } from './csrf';
import { setForcedLoginNotice } from './loginNotice';

export const SESSION_QUERY_KEY = ['session'] as const;

/**
 * 起動時にセッションを確認する（詳細設計 API 4.1 #3）。
 * GET /auth/session は「操作」に数えられ、無操作60分の判定を延ばす（API 2.1）。
 * タブに焦点が戻っただけ・回線が戻っただけでは呼ばない（NFR-009、RV0-013）。
 * 状態の変化（パスワード変更の強制など）は、次の API 応答（401・403）で気づく。
 * 延長は［続ける］（ログイン期限の予告。5.8）が明示的に呼ぶ。
 */
export const sessionQueryOptions = {
  queryKey: SESSION_QUERY_KEY,
  queryFn: ({ signal }: { signal: AbortSignal }) => fetchSession(signal),
  staleTime: 30_000,
  retry: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const;

export function useSession() {
  return useQuery(sessionQueryOptions);
}

/** 認証の応答（Session）を受けたとき：CSRF トークンを更新し、セッションのキャッシュを置き換える。 */
export function storeSession(client: QueryClient, session: Session): void {
  setCsrfToken(session.csrfToken);
  setForcedLoginNotice(null);
  client.setQueryData(SESSION_QUERY_KEY, session);
}

export type { LoginNotice } from './loginNotice';
