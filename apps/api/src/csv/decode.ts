/**
 * 取り込む CSV の文字コードの判定と復号（API 5.3 前処理 1。DES-066）。
 *  - 先頭が UTF-8 の BOM → UTF-8（BOM を除く）
 *  - なければ UTF-8 として厳密に復号 → 失敗なら Shift_JIS（CP932）で厳密に復号
 *  - どちらでも読めない・NUL を含む → CSV_FILE_UNREADABLE、Excel のファイル（先頭 `PK`）→ CSV_FILE_TYPE_UNSUPPORTED
 *
 * Shift_JIS は Node 組み込みの `TextDecoder('shift_jis')`（WHATWG の Shift_JIS ＝ Windows-31J の拡張を含む）を
 * `fatal: true` で使う：設計の iconv-lite は不正な並びを黙って U+FFFD にするため厳密に判定できず、依存も増える
 * （実装メモ B-95）。
 */

export type DecodeResult =
  | { ok: true; text: string; encoding: 'UTF-8' | 'Shift_JIS' }
  | { ok: false; code: 'CSV_FILE_UNREADABLE' | 'CSV_FILE_TYPE_UNSUPPORTED' };

const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((b, i) => bytes[i] === b);
}

function strictDecode(label: 'utf-8' | 'shift_jis', bytes: Uint8Array): string | null {
  try {
    // ignoreBOM: true は BOM を本文に残す指定。BOM は呼び出し側が先に取り除くので、ここでは残らない。
    return new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function decodeCsvBytes(bytes: Uint8Array): DecodeResult {
  // .xlsx・.zip（先頭 PK）。文字コードの判定の前に弾く（バイナリを復号しない）。
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    return { ok: false, code: 'CSV_FILE_TYPE_UNSUPPORTED' };
  }
  // 古い Excel（.xls。OLE）。
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])) {
    return { ok: false, code: 'CSV_FILE_TYPE_UNSUPPORTED' };
  }
  // NUL を含む（UTF-16 のファイル・バイナリ）。
  if (bytes.includes(0)) return { ok: false, code: 'CSV_FILE_UNREADABLE' };

  if (startsWith(bytes, UTF8_BOM)) {
    const text = strictDecode('utf-8', bytes.subarray(UTF8_BOM.length));
    return text === null
      ? { ok: false, code: 'CSV_FILE_UNREADABLE' }
      : { ok: true, text, encoding: 'UTF-8' };
  }
  const utf8 = strictDecode('utf-8', bytes);
  if (utf8 !== null) return { ok: true, text: utf8, encoding: 'UTF-8' };
  const sjis = strictDecode('shift_jis', bytes);
  if (sjis !== null) return { ok: true, text: sjis, encoding: 'Shift_JIS' };
  return { ok: false, code: 'CSV_FILE_UNREADABLE' };
}
