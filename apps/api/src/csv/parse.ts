/**
 * CSV の解析（API 5.3 前処理 2。RFC 4180 相当・コンマ区切り・二重引用符の囲みと `""`・セルの中の改行）。
 *  - 改行は CRLF・LF・CR を受け付ける。解析の前に LF にそろえる（セルの中の改行も LF に統一される。設計の規則）。
 *  - レコード番号は先頭からの位置（1 始まり。セルの中の改行は数えない＝Excel の行番号）。空行も 1 件に数える。
 *  - 引用符の誤り（閉じていない・途中の引用符など）は CSV_MALFORMED（引用符がずれた CSV を、黙って別の列に割り当てない）。
 *  - 1 行の列の数が `maxColumns` を超えたら、その場で解析を打ち切る（CSV_TOO_MANY_COLUMNS。SEC-097 ①）。
 *    コンマだけの 5MB の行を、500 万個のセルとして作ってから断ることをしない。
 */
import { parse } from 'csv-parse/sync';

export type ParseResult =
  | { ok: true; records: string[][] }
  | { ok: false; reason: 'malformed' | 'too-many-columns'; record: number | null };

/** 列の数の超過を、`csv-parse` の `cast` の中から外へ知らせるための目印。 */
class TooManyColumns extends Error {
  constructor(readonly record: number) {
    super('too many columns');
  }
}

/**
 * `maxRecords` 件を超えた分は読まない（見出し探しの範囲＋データ行の上限＋1 で、行数超過だけ分かればよい）。
 * 1 行の列が `maxColumns` を超えたら打ち切る。
 */
export function parseCsvRecords(text: string, maxRecords: number, maxColumns: number): ParseResult {
  const unified = text.replace(/\r\n?/g, '\n');
  try {
    const records: string[][] = parse(unified, {
      delimiter: ',',
      quote: '"',
      escape: '"',
      record_delimiter: '\n',
      relax_column_count: true, // 列数の誤りは行ごとのエラーとして自分で報告する
      skip_empty_lines: false, // 空行も 1 レコード（行番号を Excel と合わせる）
      bom: false,
      trim: false,
      to: maxRecords,
      info: false,
      // 各セルを、変換せずに通すだけ。列の番号（0 始まり）が上限に達したら、残りを読まずに打ち切る。
      cast: (value, context) => {
        if (context.index >= maxColumns) throw new TooManyColumns(context.records + 1);
        return value;
      },
    });
    return { ok: true, records };
  } catch (err) {
    if (err instanceof TooManyColumns) {
      return { ok: false, reason: 'too-many-columns', record: err.record };
    }
    const rec =
      typeof err === 'object' && err !== null && 'records' in err && typeof err.records === 'number'
        ? err.records + 1
        : null;
    return { ok: false, reason: 'malformed', record: rec };
  }
}
