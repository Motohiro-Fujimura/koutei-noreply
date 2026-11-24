/** CSV の読み書き（試験用。RFC 4180 の範囲：二重引用符・引用符内の改行・コンマ・BOM）。 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function csvEscape(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** UTF-8（BOM つき）・CRLF の CSV を書く。 */
export function writeCsv(path: string, rows: string[][]): void {
  writeFileSync(
    path,
    `\uFEFF${rows.map((r) => r.map(csvEscape).join(',')).join('\r\n')}\r\n`,
    'utf8',
  );
}

export function readCsv(path: string): string[][] {
  return parseCsv(readFileSync(path, 'utf8'));
}

/** Excel の 13 列（B〜M）に近い取り込み用の見出し。 */
export const IMPORT_HEADER = [
  '案件区分',
  '案件名',
  'タスク',
  '進捗ステータス',
  '予定納期',
  '予定工数(h)',
  '予定担当者',
  '実担当者',
  '開始日時',
  '終了日時',
  '実工数(h)',
  '工程',
  '予定開始日',
  '進捗率',
  'メモ',
];

/** Shift_JIS の CSV を書く（iconv-lite は pnpm の保管場所から借りる。依存は足さない）。 */
export function writeCsvShiftJis(path: string, rows: string[][]): void {
  const base = resolve(import.meta.dirname, '..', '..', '..', 'node_modules', '.pnpm');
  const dir = readdirSync(base).find((d) => d.startsWith('iconv-lite@'));
  if (dir === undefined) throw new Error('iconv-lite が見つかりません');
  const req = createRequire(join(base, dir, 'node_modules', 'iconv-lite', 'package.json'));
  const iconv = req('./lib/index.js') as { encode: (s: string, enc: string) => Buffer };
  const text = `${rows.map((r) => r.map(csvEscape).join(',')).join('\r\n')}\r\n`;
  writeFileSync(path, iconv.encode(text, 'Shift_JIS'));
}
