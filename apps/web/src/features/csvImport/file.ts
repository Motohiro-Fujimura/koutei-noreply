/** 画面でのファイルの検査（設計 7.13.2）。サーバーも同じ条件で検査する（5MB・.csv）。 */
import { messages } from '../../messages';
import { CSV_LIMITS } from '../../shared';

export const MAX_CSV_BYTES = CSV_LIMITS.maxBytes;

/** 「312 KB」「7.2 MB」の形（1,024 進） */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 誤りがあれば利用者に見せる文言を返す。なければ null */
export function validateCsvFile(file: { name: string; size: number } | null): string | null {
  const m = messages.csvImport.upload;
  if (!file) return m.noFile;
  if (!/\.csv$/i.test(file.name)) return m.notCsv(file.name);
  if (file.size > MAX_CSV_BYTES) return m.tooLarge(formatSize(file.size));
  return null;
}
