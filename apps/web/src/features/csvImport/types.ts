/**
 * CSV 取り込みの応答の型（詳細設計 API 4.10 の `ImportSummary` と #62 の応答）。
 * 型は `@app/shared`（`csv.ts`）のスキーマから導いたものの再公開（実装メモ W5-1）。受信の検査（zod の parse）はしない（W2-1 と同じ）。
 */
import type { CommitImportResponse, ImportSummary } from '../../shared';

export type { ImportSummary, ImportWarning } from '../../shared';
export type CommitResult = CommitImportResponse;
export type ImportStatus = ImportSummary['status'];
export type UnmatchedAssignee = ImportSummary['unmatchedAssignees'][number];
