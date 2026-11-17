/**
 * 変更履歴の1件と、1ページ分の応答（詳細設計 API 4.6）。型は `@app/shared`（`views.ts`）の再公開（実装メモ W4-2）。
 * 受信の検査はしない（W2-1 と同じ）。#40 の拡張（`entity.isDeleted`・`importTaskCount`）は共有の型に含まれる。
 */
export type { HistoryEntry, HistoryResponse as HistoryPage } from '../../shared';
