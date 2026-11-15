import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';
import { byteCapacity, encodeQr } from './qr';

/** 行列を RGBA の画素にする（1モジュール 4 px・周囲に 4 モジュールの余白）。復号器に渡す形。 */
function toPixels(matrix: boolean[][], modulePx = 4, quiet = 4) {
  const total = matrix.length + quiet * 2;
  const width = total * modulePx;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  matrix.forEach((row, my) =>
    row.forEach((dark, mx) => {
      if (!dark) return;
      for (let dy = 0; dy < modulePx; dy += 1) {
        for (let dx = 0; dx < modulePx; dx += 1) {
          const x = (mx + quiet) * modulePx + dx;
          const y = (my + quiet) * modulePx + dy;
          const i = (y * width + x) * 4;
          data[i] = 0;
          data[i + 1] = 0;
          data[i + 2] = 0;
        }
      }
    }),
  );
  return { data, width };
}

function decode(matrix: boolean[][]): string | null {
  const { data, width } = toPixels(matrix);
  return jsQR(data, width, width)?.data ?? null;
}

/** 決まった疑似乱数で、ASCII の印字可能文字だけの文字列を作る（再現できるように） */
function sampleText(length: number, seed: number): string {
  let x = seed >>> 0 || 1;
  let out = '';
  for (let i = 0; i < length; i += 1) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out += String.fromCharCode(0x21 + ((x >>> 16) % 94));
  }
  return out;
}

const REAL_URI =
  'otpauth://totp/%E5%B7%A5%E7%A8%8B%E7%AE%A1%E7%90%86%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0:admin01?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=%E5%B7%A5%E7%A8%8B%E7%AE%A1%E7%90%86%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0&algorithm=SHA1&digits=6&period=30';

describe('QR の往復（符号化 → 画素 → jsQR で復号 → 元の文字列）', () => {
  for (const ecc of ['L', 'M'] as const) {
    it(`誤り訂正 ${ecc}：型番 1〜20 のそれぞれで、容量いっぱいの文字列が戻る`, () => {
      for (let ver = 1; ver <= 20; ver += 1) {
        const text = sampleText(byteCapacity(ver, ecc), ver * 31 + (ecc === 'L' ? 1 : 2));
        const matrix = encodeQr(text, { ecc, version: ver });
        expect(matrix.length, `型番 ${ver}`).toBe(ver * 4 + 17);
        expect(decode(matrix), `${ecc} 型番 ${ver}`).toBe(text);
      }
    });
  }

  it('8 種のマスクすべて（L・M、型番 1・7・11・20）で元の文字列に戻る', () => {
    for (const ecc of ['L', 'M'] as const) {
      for (const ver of [1, 7, 11, 20]) {
        for (let mask = 0; mask < 8; mask += 1) {
          const text = sampleText(Math.floor(byteCapacity(ver, ecc) * 0.8), ver * 7 + mask);
          const matrix = encodeQr(text, { ecc, version: ver, mask });
          expect(decode(matrix), `${ecc} 型番 ${ver} マスク ${mask}`).toBe(text);
        }
      }
    }
  });

  it('実際の長さ（約 250 バイト）の otpauth URI が戻る（型番 7 以上＝型番情報を使う範囲）', () => {
    expect(new TextEncoder().encode(REAL_URI).length).toBeGreaterThan(240);
    const matrix = encodeQr(REAL_URI);
    expect(matrix.length).toBeGreaterThanOrEqual(7 * 4 + 17);
    expect(decode(matrix)).toBe(REAL_URI);
  });

  it('日本語（UTF-8 の多バイト）も戻る', () => {
    const text = '工程管理システム:山田太郎';
    expect(decode(encodeQr(text))).toBe(text);
  });
});
