/**
 * `GET /views/gantt` の応答（詳細設計 API 4.5 #42）。型は `@app/shared`（`views.ts`）のスキーマから導いたものの再公開
 * （実装メモ W4-2）。受信の検査（zod の `parse`）はしない（W2-1 と同じ）。
 */
import type { GanttResponse } from '../../shared';

export type { GanttItem, GanttResponse } from '../../shared';
export type GanttProcess = GanttResponse['processes'][number];
export type GanttStatus = GanttResponse['items'][number]['status'];
