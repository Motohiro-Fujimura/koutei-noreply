/**
 * 変更履歴（change_histories。データ編 2.10）の書き込み。追記専用の表で、対象の更新と同じトランザクションで書く
 * （REQ-044。記録のない操作を残さない）。今回の範囲は工程（entity_type = 'process'）と、工程の削除に伴うタスクの移動。
 * タスクの履歴は、タスク API のインクリメントで同じ部品に足す。
 */
import { randomUUID } from 'node:crypto';
import type { HistoryEntityType, HistoryOperation } from '@app/shared';
import type { Db } from '../auth/sessions.js';

export interface HistoryRow {
  entityType: HistoryEntityType;
  entityId: string;
  projectId: string;
  operation: HistoryOperation;
  /** 変更の項目名（登録・削除は null）。 */
  fieldName?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
}

/** 1回の操作でまとめて記録する行の ID（同じ batch_id）。 */
export function newBatchId(): string {
  return randomUUID();
}

export async function recordHistory(
  db: Db,
  p: {
    batchId: string;
    actorId: string;
    rows: readonly HistoryRow[];
    /** CSV 取り込みで作った行のとき、取り込みの ID（csv_imports は 24 時間で消えるため外部キーにしない）。 */
    importId?: string;
  },
): Promise<void> {
  if (p.rows.length === 0) return;
  // 5,000 件規模の取り込みでもバインド変数の上限（Prisma は 1 文あたり 32,767）に当たらないよう、分けて書く。
  for (let i = 0; i < p.rows.length; i += HISTORY_CHUNK) {
    await insertChunk(db, p, p.rows.slice(i, i + HISTORY_CHUNK));
  }
}

const HISTORY_CHUNK = 1_000;

async function insertChunk(
  db: Db,
  p: { batchId: string; actorId: string; importId?: string },
  rows: readonly HistoryRow[],
): Promise<void> {
  await db.changeHistory.createMany({
    data: rows.map((r) => ({
      batchId: p.batchId,
      entityType: r.entityType,
      entityId: r.entityId,
      projectId: r.projectId,
      operation: r.operation,
      fieldName: r.fieldName ?? null,
      oldValue: r.oldValue ?? null,
      newValue: r.newValue ?? null,
      actorId: p.actorId,
      importId: p.importId ?? null,
    })),
  });
}
