/** Prisma・ドライバーのエラーの入れ子の中から SQLSTATE を探す（メッセージは言語に依存するため使わない）。 */
export function findSqlState(err: unknown, depth = 0): string | undefined {
  if (depth > 5 || typeof err !== 'object' || err === null) return undefined;
  const e = err as Record<string, unknown>;
  for (const key of ['code', 'sqlState', 'originalCode']) {
    const v = e[key];
    if (typeof v === 'string' && /^[0-9A-Z]{5}$/.test(v) && !/^P\d{4}$/.test(v)) return v;
  }
  return (
    findSqlState(e['meta'], depth + 1) ??
    findSqlState(e['cause'], depth + 1) ??
    findSqlState(e['originalError'], depth + 1) ??
    findSqlState(e['driverAdapterError'], depth + 1)
  );
}
