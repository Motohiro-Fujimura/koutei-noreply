/**
 * タスク系 API の応答の型（API 2.2・4.4・4.5）。`@app/shared` のスキーマから導いた型の再公開（実装メモ W3-1）。
 * 受信の検査（zod の `parse`）は行わず型だけ使う（W-2 と同じ）。
 */
export type {
  KanbanCard,
  KanbanColumn,
  KanbanResponse,
  StatusRef,
  Task,
  TaskListItem,
  TaskListResponse,
} from '../../shared';
