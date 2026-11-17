import { apiFetch, apiPath } from '../../api/client';
import type { CommitResult, ImportSummary } from './types';

export const importKey = (id: string) => ['csv-import', id] as const;

/** #59：アップロードと全行の検査（登録はしない）。multipart のフィールドは `file` 1つ */
export function uploadCsv(file: File, signal?: AbortSignal): Promise<ImportSummary> {
  const body = new FormData();
  body.append('file', file);
  return apiFetch<ImportSummary>('/csv-imports', { method: 'POST', body, signal });
}

/** #60 */
export const fetchImport = (id: string, signal?: AbortSignal) =>
  apiFetch<ImportSummary>(apiPath`/csv-imports/${id}`, { signal });

/** #61：担当者の対応付けの保存（`userId` が null は「未設定」） */
export const saveMapping = (
  id: string,
  version: number,
  mappings: { sourceName: string; userId: string | null }[],
) =>
  apiFetch<ImportSummary>(apiPath`/csv-imports/${id}/assignee-mapping`, {
    method: 'PUT',
    body: { version, mappings },
  });

/** #62：確定（再認証が必要。呼び出し側が useReauth の run で包む） */
export const commitImport = (id: string, version: number) =>
  apiFetch<CommitResult>(apiPath`/csv-imports/${id}/commit`, {
    method: 'POST',
    body: { version },
  });

/** #63：中止（破棄） */
export const discardImport = (id: string) =>
  apiFetch<void>(apiPath`/csv-imports/${id}`, { method: 'DELETE' });
