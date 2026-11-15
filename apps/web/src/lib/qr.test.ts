import { describe, expect, it } from 'vitest';
import {
  addEccAndInterleave,
  encodeQr,
  numDataCodewords,
  numRawDataModules,
  rsComputeDivisor,
  rsComputeRemainder,
} from './qr';

describe('QR 生成（自前の実装）', () => {
  it('ISO/IEC 18004 の例：1-M「01234567」のデータ 16 語から誤り訂正 10 語が求まる', () => {
    const data = [
      0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec,
      0x11,
    ];
    const ecc = rsComputeRemainder(data, rsComputeDivisor(10));
    expect(ecc).toEqual([0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
  });

  it('型番 1〜20 のデータ容量が規格の表と一致する', () => {
    const L = [
      19, 34, 55, 80, 108, 136, 156, 194, 232, 274, 324, 370, 428, 461, 523, 589, 647, 721, 795,
      861,
    ];
    const M = [
      16, 28, 44, 64, 86, 108, 124, 154, 182, 216, 254, 290, 334, 365, 415, 453, 507, 563, 627, 669,
    ];
    L.forEach((cap, i) => expect(numDataCodewords(i + 1, 'L')).toBe(cap));
    M.forEach((cap, i) => expect(numDataCodewords(i + 1, 'M')).toBe(cap));
    // 総モジュール数（既知の値）
    expect(numRawDataModules(1)).toBe(208);
    expect(numRawDataModules(2)).toBe(359);
    expect(numRawDataModules(7)).toBe(1568);
  });

  it('インターリーブ後の長さは総コード語数と一致する', () => {
    for (let ver = 1; ver <= 20; ver += 1) {
      for (const ecc of ['L', 'M'] as const) {
        const data = new Array<number>(numDataCodewords(ver, ecc)).fill(0x11);
        expect(addEccAndInterleave(data, ver, ecc)).toHaveLength(
          Math.floor(numRawDataModules(ver) / 8),
        );
      }
    }
  });

  it('行列：大きさ・3つの位置検出パターン・タイミングパターン', () => {
    const url = 'otpauth://totp/x:taro?secret=ABCDEFGHIJKLMNOP&issuer=x';
    const m = encodeQr(url);
    const n = m.length;
    expect(n).toBeGreaterThanOrEqual(21);
    expect((n - 17) % 4).toBe(0);
    // 左上・右上・左下の位置検出パターンの外周（7x7 の枠）は黒
    for (const [ox, oy] of [
      [0, 0],
      [n - 7, 0],
      [0, n - 7],
    ] as const) {
      for (let i = 0; i < 7; i += 1) {
        expect(m[oy]![ox + i]).toBe(true);
        expect(m[oy + 6]![ox + i]).toBe(true);
        expect(m[oy + i]![ox]).toBe(true);
        expect(m[oy + i]![ox + 6]).toBe(true);
      }
      expect(m[oy + 3]![ox + 3]).toBe(true);
      expect(m[oy + 1]![ox + 1]).toBe(false);
    }
    for (let i = 8; i < n - 8; i += 1) {
      expect(m[6]![i]).toBe(i % 2 === 0);
      expect(m[i]![6]).toBe(i % 2 === 0);
    }
    expect(m[n - 8]![8]).toBe(true); // 常に黒のモジュール
  });

  it('日本語の issuer を含む実際の長さの URI も生成できる', () => {
    const uri =
      'otpauth://totp/%E5%B7%A5%E7%A8%8B%E7%AE%A1%E7%90%86%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0:admin01?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=%E5%B7%A5%E7%A8%8B%E7%AE%A1%E7%90%86%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0&algorithm=SHA1&digits=6&period=30';
    expect(() => encodeQr(uri)).not.toThrow();
  });

  it('長すぎる入力は例外', () => {
    expect(() => encodeQr('a'.repeat(2000))).toThrow();
  });
});
