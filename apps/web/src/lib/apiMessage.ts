import { isApiError } from '../api/problem';
import { messages } from '../messages';

export interface ErrorText {
  message: string;
  /** 想定外（5xx）のときだけ示す。ログとの照合用 */
  requestId?: string | undefined;
}

/**
 * フォームの上部に出す、共通の失敗の文言（設計 6.3）。
 * サーバーの title・detail は 4xx の定型の場合だけ使い、5xx では内部の情報を出さない（NFR-013）。
 */
export function describeApiError(error: unknown): ErrorText {
  if (!isApiError(error)) return { message: messages.auth.api.unknown };
  if (error.isNetworkError) return { message: messages.error.network.body };
  if (error.code === 'RATE_LIMITED' || error.status === 429) {
    return { message: messages.error.rateLimited };
  }
  if (error.code === 'SERVICE_BUSY') return { message: messages.auth.api.busy };
  if (error.status === 503) {
    return { message: `${messages.error.maintenance.title}。${messages.error.maintenance.body}` };
  }
  if (error.status >= 500) {
    return { message: messages.error.server.body, requestId: error.requestId };
  }
  if (error.status === 403 && error.code === 'FORBIDDEN') {
    return { message: messages.auth.api.forbidden };
  }
  return { message: error.detail ?? error.title };
}
