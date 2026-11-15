/*
 * 本ファイルは、Project Nayuki の「QR Code generator library」（MIT License）を土台にした派生物である。
 * 構造・式・手順（データ領域の総モジュール数の式、ブロック分割とインターリーブ、形式情報・型番情報の
 * 描画、コード語の配置）が同ライブラリと一致する。TypeScript への書き換え、バイトモード・誤り訂正 L／M・
 * 型番 1〜20 への限定、マスク選択の簡略化を行っている。
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */

/**
 * QR コードの生成（バイトモード・誤り訂正 M／L・型番 1〜20）。
 * 設計 7.3「QR コードは画面で otpauthUri から生成する（外部サービスは使わない）」（SEC-017）のため、
 * 画面内で完結する実装を置く。アルゴリズムは ISO/IEC 18004 に従う。
 * ライブラリに置き換える場合は、`encodeQr` と同じ形（真偽値の行列を返す関数）にすれば
 * `QrCode` 部品はそのまま使える（置き換えの判断は発注者。実装メモ W1-1）。
 */

type Ecc = 'L' | 'M';

// 誤り訂正の形式ビット（L = 1、M = 0）
const FORMAT_BITS: Record<Ecc, number> = { L: 1, M: 0 };

// 添字は型番（0 は未使用）。ISO/IEC 18004 の表 9。
const ECC_CODEWORDS_PER_BLOCK: Record<Ecc, number[]> = {
  L: [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28],
  M: [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26],
};
const NUM_BLOCKS: Record<Ecc, number[]> = {
  L: [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8],
  M: [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16],
};
const MAX_VERSION = 20;

/** 型番ごとのデータ部の総モジュール数（誤り訂正・形式情報などを除く）。 */
export function numRawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

/** データコード語の数 */
export function numDataCodewords(ver: number, ecc: Ecc): number {
  return (
    Math.floor(numRawDataModules(ver) / 8) -
    ECC_CODEWORDS_PER_BLOCK[ecc][ver]! * NUM_BLOCKS[ecc][ver]!
  );
}

// ---- ガロア体 GF(2^8)・リード・ソロモン符号 ----

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

export function rsComputeDivisor(degree: number): number[] {
  const result: number[] = new Array<number>(degree - 1).fill(0);
  result.push(1);
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < result.length; j += 1) {
      result[j] = gfMultiply(result[j]!, root);
      if (j + 1 < result.length) result[j] = result[j]! ^ result[j + 1]!;
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

export function rsComputeRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result: number[] = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] = result[i]! ^ gfMultiply(coef, factor);
    });
  }
  return result;
}

// ---- データの符号化 ----

function utf8(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

function pushBits(bits: number[], value: number, length: number): void {
  for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
}

function charCountBits(ver: number): number {
  return ver <= 9 ? 8 : 16;
}

function buildDataCodewords(bytes: number[], ver: number, ecc: Ecc): number[] {
  const capacityBits = numDataCodewords(ver, ecc) * 8;
  const bits: number[] = [];
  pushBits(bits, 0b0100, 4); // バイトモード
  pushBits(bits, bytes.length, charCountBits(ver));
  for (const b of bytes) pushBits(bits, b, 8);
  pushBits(bits, 0, Math.min(4, capacityBits - bits.length)); // 終端
  while (bits.length % 8 !== 0) bits.push(0);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) pushBits(bits, pad, 8);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    out.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  }
  return out;
}

/** ブロックに分け、誤り訂正符号を付けてインターリーブする。 */
export function addEccAndInterleave(data: readonly number[], ver: number, ecc: Ecc): number[] {
  const numBlocks = NUM_BLOCKS[ecc][ver]!;
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecc][ver]!;
  const rawCodewords = Math.floor(numRawDataModules(ver) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);

  const blocks: number[][] = [];
  const divisor = rsComputeDivisor(blockEccLen);
  for (let i = 0, k = 0; i < numBlocks; i += 1) {
    const dat = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1));
    k += dat.length;
    const eccWords = rsComputeRemainder(dat, divisor);
    if (i < numShortBlocks) dat.push(0);
    blocks.push([...dat, ...eccWords]);
  }

  const result: number[] = [];
  for (let i = 0; i < blocks[0]!.length; i += 1) {
    blocks.forEach((block, j) => {
      // 短いブロックの詰め物（0）は飛ばす
      if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i]!);
    });
  }
  return result;
}

// ---- 行列の組み立て ----

function alignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const size = ver * 4 + 17;
  const step = Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
  return result;
}

function getBit(x: number, i: number): boolean {
  return ((x >>> i) & 1) !== 0;
}

class Matrix {
  readonly modules: boolean[][];
  readonly isFunction: boolean[][];

  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }

  setFunction(x: number, y: number, dark: boolean): void {
    this.modules[y]![x] = dark;
    this.isFunction[y]![x] = true;
  }

  drawFunctionPatterns(ver: number, ecc: Ecc): void {
    const { size } = this;
    for (let i = 0; i < size; i += 1) {
      this.setFunction(6, i, i % 2 === 0);
      this.setFunction(i, 6, i % 2 === 0);
    }
    this.drawFinder(3, 3);
    this.drawFinder(size - 4, 3);
    this.drawFinder(3, size - 4);
    const pos = alignmentPositions(ver);
    const n = pos.length;
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
        this.drawAlignment(pos[i]!, pos[j]!);
      }
    }
    this.drawFormatBits(ecc, 0); // 場所の確保（マスクの決定後に書き直す）
    this.drawVersion(ver);
  }

  drawFinder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < this.size && y >= 0 && y < this.size) {
          this.setFunction(x, y, dist !== 2 && dist !== 4);
        }
      }
    }
  }

  drawAlignment(cx: number, cy: number): void {
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        this.setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  drawFormatBits(ecc: Ecc, mask: number): void {
    const { size } = this;
    const data = (FORMAT_BITS[ecc] << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    for (let i = 0; i <= 5; i += 1) this.setFunction(8, i, getBit(bits, i));
    this.setFunction(8, 7, getBit(bits, 6));
    this.setFunction(8, 8, getBit(bits, 7));
    this.setFunction(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i += 1) this.setFunction(14 - i, 8, getBit(bits, i));
    for (let i = 0; i < 8; i += 1) this.setFunction(size - 1 - i, 8, getBit(bits, i));
    for (let i = 8; i < 15; i += 1) this.setFunction(8, size - 15 + i, getBit(bits, i));
    this.setFunction(8, size - 8, true); // 常に黒のモジュール
  }

  drawVersion(ver: number): void {
    if (ver < 7) return;
    let rem = ver;
    for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (ver << 12) | rem;
    for (let i = 0; i < 18; i += 1) {
      const color = getBit(bits, i);
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.setFunction(a, b, color);
      this.setFunction(b, a, color);
    }
  }

  drawCodewords(data: readonly number[]): void {
    const { size } = this;
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert += 1) {
        for (let j = 0; j < 2; j += 1) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!this.isFunction[y]![x] && i < data.length * 8) {
            this.modules[y]![x] = getBit(data[i >>> 3]!, 7 - (i & 7));
            i += 1;
          }
        }
      }
    }
  }

  applyMask(mask: number): void {
    for (let y = 0; y < this.size; y += 1) {
      for (let x = 0; x < this.size; x += 1) {
        let invert: boolean;
        switch (mask) {
          case 0:
            invert = (x + y) % 2 === 0;
            break;
          case 1:
            invert = y % 2 === 0;
            break;
          case 2:
            invert = x % 3 === 0;
            break;
          case 3:
            invert = (x + y) % 3 === 0;
            break;
          case 4:
            invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
            break;
          case 5:
            invert = ((x * y) % 2) + ((x * y) % 3) === 0;
            break;
          case 6:
            invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
            break;
          default:
            invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
        }
        if (!this.isFunction[y]![x] && invert) this.modules[y]![x] = !this.modules[y]![x];
      }
    }
  }

  /** マスクの選択のための減点（ISO/IEC 18004 の 4 規則。選択に使うだけで、読み取りの可否には影響しない）。 */
  penalty(): number {
    const { size, modules } = this;
    let result = 0;
    const runPenalty = (get: (i: number) => boolean): number => {
      let score = 0;
      let run = 1;
      for (let i = 1; i < size; i += 1) {
        if (get(i) === get(i - 1)) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
      // 1:1:3:1:1 の並び（前後が白）
      const seq = Array.from({ length: size }, (_, i) => (get(i) ? 1 : 0)).join('');
      for (const pattern of ['10111010000', '00001011101']) {
        let at = seq.indexOf(pattern);
        while (at !== -1) {
          score += 40;
          at = seq.indexOf(pattern, at + 1);
        }
      }
      return score;
    };
    for (let y = 0; y < size; y += 1) result += runPenalty((i) => modules[y]![i]!);
    for (let x = 0; x < size; x += 1) result += runPenalty((i) => modules[i]![x]!);
    for (let y = 0; y < size - 1; y += 1) {
      for (let x = 0; x < size - 1; x += 1) {
        const c = modules[y]![x]!;
        if (c === modules[y]![x + 1] && c === modules[y + 1]![x] && c === modules[y + 1]![x + 1]) {
          result += 3;
        }
      }
    }
    let dark = 0;
    for (const row of modules) for (const m of row) if (m) dark += 1;
    const total = size * size;
    result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return result;
  }
}

export interface EncodeOptions {
  /** 誤り訂正レベルを固定する（既定：M で入らなければ L） */
  ecc?: Ecc;
  /** 型番を固定する（試験用。入らなければ例外） */
  version?: number;
  /** マスク番号（0〜7）を固定する（試験用。既定は減点が最小のもの） */
  mask?: number;
}

/** 型番ごとのデータ容量（バイトモードのバイト数） */
export function byteCapacity(ver: number, ecc: Ecc): number {
  return numDataCodewords(ver, ecc) - (charCountBits(ver) === 8 ? 2 : 3);
}

/** 文字列を QR コードの行列（true＝黒）にする。長すぎる場合は例外。 */
export function encodeQr(text: string, options: EncodeOptions = {}): boolean[][] {
  const bytes = utf8(text);
  const eccs: readonly Ecc[] = options.ecc ? [options.ecc] : ['M', 'L'];
  const masks = options.mask === undefined ? [0, 1, 2, 3, 4, 5, 6, 7] : [options.mask];
  const firstVersion = options.version ?? 1;
  const lastVersion = options.version ?? MAX_VERSION;
  for (const ecc of eccs) {
    for (let ver = firstVersion; ver <= lastVersion; ver += 1) {
      if (bytes.length > byteCapacity(ver, ecc)) continue;

      const data = buildDataCodewords(bytes, ver, ecc);
      const all = addEccAndInterleave(data, ver, ecc);
      const base = new Matrix(ver * 4 + 17);
      base.drawFunctionPatterns(ver, ecc);
      base.drawCodewords(all);

      let best: Matrix | null = null;
      let bestPenalty = Infinity;
      for (const mask of masks) {
        const trial = new Matrix(base.size);
        for (let y = 0; y < base.size; y += 1) {
          trial.modules[y] = [...base.modules[y]!];
          trial.isFunction[y] = [...base.isFunction[y]!];
        }
        trial.applyMask(mask);
        trial.drawFormatBits(ecc, mask);
        const p = trial.penalty();
        if (p < bestPenalty) {
          best = trial;
          bestPenalty = p;
        }
      }
      return best!.modules;
    }
  }
  throw new Error('QR コードにできる長さを超えています');
}
