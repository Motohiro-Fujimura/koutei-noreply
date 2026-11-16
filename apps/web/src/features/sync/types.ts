/**
 * `GET /sync` の応答（詳細設計 API 4.8 #57）。型は `@app/shared`（`views.ts`）の再公開（実装メモ W4-2）。
 * 受信の検査（zod の `parse`）はしない（W2-1 と同じ）。未知のキー・未知の `global` の名前は無視する（API 2.4）。
 */
import type { SyncResponse } from '../../shared';

export type { SyncResponse } from '../../shared';
export type SyncChanges = SyncResponse['changes'];

/** 応答が欠けていても落ちないように整える（古い・新しいサーバーの差を吸収） */
export function normalizeChanges(c: Partial<SyncChanges> | undefined): SyncChanges {
  return {
    tasks: {
      changed: c?.tasks?.changed ?? [],
      deleted: c?.tasks?.deleted ?? [],
      overflow: c?.tasks?.overflow ?? false,
    },
    processes: { changed: c?.processes?.changed ?? [], deleted: c?.processes?.deleted ?? [] },
    projects: { changed: c?.projects?.changed ?? [] },
    members: {
      changedProjectIds: c?.members?.changedProjectIds ?? [],
      mine: c?.members?.mine ?? false,
    },
    global: c?.global ?? [],
  };
}
