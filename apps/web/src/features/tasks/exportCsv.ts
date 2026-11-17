/**
 * SCR-06 の CSV 出力（設計 7.6.6・DES-017、API 4.9 #58）。
 * サーバーが画面の絞り込み・並べ替えと同じ条件で全件を書き出す。画面はその条件を渡し、受け取ったファイルを保存する。
 */
import { apiDownload, type QueryValue } from '../../api/client';
import { filtersToQuery, type TaskFilters } from './filters';

/**
 * #58 に渡すクエリ。`GET /tasks` と同じ絞り込み・`sort`（担当者の複数・「未設定」＝`none`・状態・期限・プロジェクト・自分・
 * アーカイブを含む）をそのまま渡す。`limit`・`offset` は渡さない（受け付けず 400 になる。API 4.9）。
 * 画面の［列の表示］で隠した列も CSV には含まれるので、列の指定は渡さない。
 */
export function exportQuery(f: TaskFilters): Record<string, QueryValue | readonly QueryValue[]> {
  return filtersToQuery(f);
}

/** サーバーが名前を示さなかったときの代わり：`tasks-20261114-1530.csv`（端末の時刻） */
export function fallbackFileName(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `tasks-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.csv`;
}

/** ブラウザの保存を始める（一時的な URL をリンクで開き、すぐ解放する） */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 保存の開始を待ってから解放する
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** CSV を作らせて保存する。保存したファイル名を返す。失敗は ApiError を投げる */
export async function downloadTasksCsv(f: TaskFilters, signal?: AbortSignal): Promise<string> {
  const file = await apiDownload('/tasks/export', { query: exportQuery(f), signal });
  const name = file.fileName ?? fallbackFileName();
  saveBlob(file.blob, name);
  return name;
}
