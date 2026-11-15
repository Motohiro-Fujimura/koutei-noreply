/**
 * サーバーが「操作」に数えた要求の時刻（ログイン期限の予告のため。設計 5.8）。
 * `GET /sync`・`GET /notices/active`・`GET /healthz` は操作に数えられない（API 2.1）ため記録しない。
 * 無操作の期限は、セッションの `idleExpiresAt` と、最後に操作が成功した時刻＋無操作の許容時間の
 * 遅いほうで決める（セッションの取得は延長のときと起動のときだけで、他の API の操作はサーバー側で期限を延ばすため）。
 * `GET /sync` の `sessionIdleExpiresAt` が使えるようになったら、`setIdleExpiresAtFromSync` で上書きできる。
 */
const NOT_COUNTED = ['/sync', '/notices/active', '/healthz'];

let lastActivityAt: number | null = null;
let syncIdleExpiresAt: number | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

export function noteServerActivity(path: string, now: number = Date.now()): void {
  if (NOT_COUNTED.some((p) => path === p || path.startsWith(`${p}?`))) return;
  lastActivityAt = now;
  emit();
}

export function setIdleExpiresAtFromSync(iso: string | null): void {
  syncIdleExpiresAt = iso ? new Date(iso).getTime() : null;
  emit();
}

export function resetActivity(): void {
  lastActivityAt = null;
  syncIdleExpiresAt = null;
  emit();
}

export function getLastActivityAt(): number | null {
  return lastActivityAt;
}

export function getSyncIdleExpiresAt(): number | null {
  return syncIdleExpiresAt;
}

export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
