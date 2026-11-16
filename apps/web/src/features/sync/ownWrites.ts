/**
 * 自分の書き込みの記録（RV4-002・003）。書き込みが成功したら `{ タスク ID → 返ってきた版番号 }` を短い間（60秒）覚え、
 * 変更確認の `tasks.changed` のうち、取り直したビューの版が記録と同じものは「自分の変更」として、強調・件数から除く。
 * 他の人が（記録のあとに）さらに変えていれば版が進んでいるので、除かれない。削除は版 null で記録する。
 */
export const OWN_WRITE_TTL_MS = 60_000;

const writes = new Map<string, { version: number | null; at: number }>();

export function recordOwnWrite(taskId: string, version: number | null, now = Date.now()): void {
  writes.set(taskId, { version, at: now });
  for (const [id, w] of writes) if (now - w.at > OWN_WRITE_TTL_MS) writes.delete(id);
}

/** 自分の書き込みの結果か（現在の版が記録と同じで、記録が新しい）。`version` は取り直したビューの版（削除は null） */
export function isOwnWrite(taskId: string, version: number | null, now = Date.now()): boolean {
  const w = writes.get(taskId);
  if (!w || now - w.at > OWN_WRITE_TTL_MS) return false;
  return w.version === version;
}

export function clearOwnWrites(): void {
  writes.clear();
}
