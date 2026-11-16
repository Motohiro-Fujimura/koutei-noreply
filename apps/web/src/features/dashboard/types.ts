/**
 * `GET /views/dashboard` の応答（詳細設計 API 4.5 #43）。型は `@app/shared`（`views.ts`）の再公開（実装メモ W4-2）。
 * 受信の検査はしない（W2-1 と同じ）。
 */
export type {
  DashboardProject,
  DashboardResponse,
  DashboardTask,
  SecurityEvent,
  SecurityEventKind,
} from '../../shared';
