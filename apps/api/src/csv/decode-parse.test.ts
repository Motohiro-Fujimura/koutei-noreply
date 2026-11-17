import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';
import { decodeCsvBytes } from './decode.js';
import { parseCsvRecords } from './parse.js';

const bytes = (s: string): Uint8Array => Buffer.from(s, 'utf8');
const sjis = (s: string): Uint8Array => iconv.encode(s, 'windows-31j');
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);

describe('文字コードの判定と復号（API 5.3 前処理 1）', () => {
  it('BOM 付き UTF-8：BOM を除いて UTF-8', () => {
    const r = decodeCsvBytes(Buffer.concat([BOM, bytes('案件名,タスク')]));
    expect(r).toEqual({ ok: true, text: '案件名,タスク', encoding: 'UTF-8' });
  });

  it('BOM なしの UTF-8', () => {
    expect(decodeCsvBytes(bytes('案件名,タスク'))).toEqual({
      ok: true,
      text: '案件名,タスク',
      encoding: 'UTF-8',
    });
  });

  it('Shift_JIS（CP932）：UTF-8 として読めなければ Shift_JIS', () => {
    const r = decodeCsvBytes(sjis('案件名,タスク,予定工数(h)\r\n新規,①丸数字,㈱'));
    expect(r).toEqual({
      ok: true,
      text: '案件名,タスク,予定工数(h)\r\n新規,①丸数字,㈱',
      encoding: 'Shift_JIS',
    });
  });

  it('ASCII だけのファイルは UTF-8 と判定する', () => {
    const r = decodeCsvBytes(bytes('a,b\r\n1,2'));
    expect(r.ok && r.encoding).toBe('UTF-8');
  });

  it('BOM があるのに本文が UTF-8 として不正なら読めない', () => {
    const r = decodeCsvBytes(Buffer.concat([BOM, Buffer.from([0x82, 0xa0])]));
    expect(r).toEqual({ ok: false, code: 'CSV_FILE_UNREADABLE' });
  });

  it('UTF-8 でも Shift_JIS でも読めない並びは CSV_FILE_UNREADABLE', () => {
    // 0x81 の後に 0x20 は Shift_JIS として不正、かつ UTF-8 でも不正。
    expect(decodeCsvBytes(Buffer.from([0x81, 0x20, 0x41]))).toEqual({
      ok: false,
      code: 'CSV_FILE_UNREADABLE',
    });
  });

  it('NUL を含む（UTF-16・バイナリ）は CSV_FILE_UNREADABLE', () => {
    const utf16 = Buffer.from('案件名,タスク', 'utf16le');
    expect(decodeCsvBytes(utf16)).toEqual({ ok: false, code: 'CSV_FILE_UNREADABLE' });
    expect(decodeCsvBytes(Buffer.from([0x41, 0x00, 0x42]))).toEqual({
      ok: false,
      code: 'CSV_FILE_UNREADABLE',
    });
  });

  it('Excel のファイル（先頭 PK＝.xlsx、OLE＝.xls）は CSV_FILE_TYPE_UNSUPPORTED', () => {
    expect(decodeCsvBytes(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))).toEqual({
      ok: false,
      code: 'CSV_FILE_TYPE_UNSUPPORTED',
    });
    expect(decodeCsvBytes(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]))).toEqual({
      ok: false,
      code: 'CSV_FILE_TYPE_UNSUPPORTED',
    });
  });

  it('空のファイルは空の文字列（見出し行がないエラーは検査が返す）', () => {
    expect(decodeCsvBytes(new Uint8Array(0))).toEqual({ ok: true, text: '', encoding: 'UTF-8' });
  });
});

const MAX_COLUMNS = 200;

describe('CSV の解析（API 5.3 前処理 2）', () => {
  const records = (text: string, max = 1_000): string[][] => {
    const r = parseCsvRecords(text, max, MAX_COLUMNS);
    if (!r.ok) throw new Error('解析に失敗');
    return r.records;
  };

  it('コンマ区切り・二重引用符の囲みと ""・セルの中のコンマ', () => {
    expect(records('a,"b,c","d""e"\r\n')).toEqual([['a', 'b,c', 'd"e']]);
  });

  it('改行は CRLF・LF・CR を受け付ける（混在も）', () => {
    expect(records('a,b\r\n1,2\n3,4\r5,6')).toEqual([
      ['a', 'b'],
      ['1', '2'],
      ['3', '4'],
      ['5', '6'],
    ]);
  });

  it('セルの中の改行は LF に統一する（CRLF・CR も）。レコード番号には数えない', () => {
    expect(records('a,"x\r\ny"\r\n"p\rq",z\r\n')).toEqual([
      ['a', 'x\ny'],
      ['p\nq', 'z'],
    ]);
  });

  it('空行も 1 レコード（行番号を Excel と合わせる）。列数が違っても受ける', () => {
    expect(records('a,b\r\n\r\n1\r\n1,2,3\r\n')).toEqual([
      ['a', 'b'],
      [''],
      ['1'],
      ['1', '2', '3'],
    ]);
  });

  it('末尾に改行がなくても、改行で終わっても同じ', () => {
    expect(records('a,b')).toEqual([['a', 'b']]);
    expect(records('a,b\r\n')).toEqual([['a', 'b']]);
    expect(records('')).toEqual([]);
  });

  it('引用符が閉じていない・途中の引用符・閉じた後の余分な文字は CSV_MALFORMED（行つき）', () => {
    expect(parseCsvRecords('a,b\n"x,y\n', 100, MAX_COLUMNS)).toEqual({
      ok: false,
      reason: 'malformed',
      record: 2,
    });
  });

  it('1 行の列が上限を超えたら、その場で打ち切る（CSV_TOO_MANY_COLUMNS。5MB のコンマだけの行も短い時間）', () => {
    const exactly = Array.from({ length: MAX_COLUMNS }, () => 'x').join(',');
    expect(records(`${exactly}\n`)[0]).toHaveLength(MAX_COLUMNS);
    expect(parseCsvRecords(`a,b\n${exactly},y\n`, 100, MAX_COLUMNS)).toEqual({
      ok: false,
      reason: 'too-many-columns',
      record: 2,
    });
    const started = Date.now();
    const commas = ','.repeat(5 * 1024 * 1024);
    const r = parseCsvRecords(`${commas}\n`, 5_101, MAX_COLUMNS);
    expect(r).toEqual({ ok: false, reason: 'too-many-columns', record: 1 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(parseCsvRecords('a,b\nx"y,z\n', 100, MAX_COLUMNS).ok).toBe(false);
    expect(parseCsvRecords('a,b\n"x"y,z\n', 100, MAX_COLUMNS).ok).toBe(false);
  });

  it('maxRecords を超えた分は読まない（行数の超過の判定に使う）', () => {
    const text = Array.from({ length: 50 }, (_, i) => String(i)).join('\n');
    expect(records(text, 10)).toHaveLength(10);
  });

  it('BOM（U+FEFF）が先頭に残っていても、そのまま 1 つめのセルに入る（BOM は復号の段階で除く）', () => {
    expect(records(`${String.fromCodePoint(0xfeff)}a,b`)[0]?.[0]).toBe(
      `${String.fromCodePoint(0xfeff)}a`,
    );
  });
});
