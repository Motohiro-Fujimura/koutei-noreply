import { describe, expect, it } from 'vitest';
import { MultiLineInputError, readHiddenLine, type HiddenInput } from './read-hidden.js';

function fake(isTTY = true) {
  let listener: ((c: string) => void) | undefined;
  const raw: boolean[] = [];
  const input: HiddenInput = {
    isTTY,
    setRawMode: (m) => raw.push(m),
    setEncoding: () => undefined,
    on: (_e, l) => (listener = l),
    removeListener: () => (listener = undefined),
    resume: () => undefined,
    pause: () => undefined,
  };
  const out: string[] = [];
  return {
    input,
    out,
    raw,
    send: (s: string) => listener?.(s),
    active: () => listener !== undefined,
  };
}

describe('readHiddenLine（入力が出力に出ない。SEC-108）', () => {
  it('入力した文字を出力に書かない。プロンプトと改行だけ。raw モードは戻す', async () => {
    const f = fake();
    const p = readHiddenLine('トークン：', f.input, { write: (t) => f.out.push(t) });
    f.send('secret-');
    f.send('tokあen\r');
    expect(await p).toBe('secret-tokあen');
    expect(f.out.join('')).toBe('トークン：\n');
    expect(f.out.join('')).not.toContain('secret');
    expect(f.raw).toEqual([true, false]);
    expect(f.active()).toBe(false);
  });

  it('貼り付け（複数文字）・Backspace を扱い、ESC の並び（矢印・括弧つき貼り付けの印）は入力に入れない', async () => {
    const f = fake();
    const p = readHiddenLine('p：', f.input, { write: (t) => f.out.push(t) });
    f.send('abcd\x7f\x7fX\x1b[Ayz');
    f.send('\x1b[20'); // 並びが途中で切れて届く
    f.send('0~tok\x1b[201~\x1bOP\r');
    expect(await p).toBe('abXyztok');
    expect(f.out.join('')).not.toContain('ab');
  });

  it('改行の後に文字があれば（複数行の貼り付け）、捨てずに止める。CRLF の改行だけなら通る（RV7-017）', async () => {
    const f = fake();
    const p = readHiddenLine('p：', f.input, { write: (t) => f.out.push(t) });
    f.send('first\nsecond');
    await expect(p).rejects.toBeInstanceOf(MultiLineInputError);
    expect(f.raw).toEqual([true, false]);
    expect(f.out.join('')).not.toContain('first');
    const g = fake();
    const q = readHiddenLine('p：', g.input, { write: (t) => g.out.push(t) });
    g.send('only\r\n');
    expect(await q).toBe('only');
    const h = fake();
    const r = readHiddenLine('p：', h.input, { write: (t) => h.out.push(t) });
    h.send('x\x1b[200~\ny\x1b[201~'); // 括弧つき貼り付けの複数行
    await expect(r).rejects.toBeInstanceOf(MultiLineInputError);
  });

  it('Ctrl-C は中止（値を返さない）。Ctrl-D（空のとき）は空文字', async () => {
    const a = fake();
    const pa = readHiddenLine('p：', a.input, { write: (t) => a.out.push(t) });
    a.send('abc\x03');
    await expect(pa).rejects.toThrow('中止');
    const b = fake();
    const pb = readHiddenLine('p：', b.input, { write: (t) => b.out.push(t) });
    b.send('\x04');
    expect(await pb).toBe('');
  });

  it('端末でなければ拒否する（出力に何も書かない）', async () => {
    const f = fake(false);
    await expect(readHiddenLine('p：', f.input, { write: (t) => f.out.push(t) })).rejects.toThrow(
      '端末',
    );
    expect(f.out).toEqual([]);
  });
});
