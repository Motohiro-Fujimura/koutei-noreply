import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MIN_MODULE_PX, QrCode, modulePixels } from './QrCode';

const URI =
  'otpauth://totp/%E5%B7%A5%E7%A8%8B%E7%AE%A1%E7%90%86%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0:admin01?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=%E5%B7%A5%E7%A8%8B%E7%AE%A1%E7%90%86%E3%82%B7%E3%82%B9%E3%83%86%E3%83%A0&algorithm=SHA1&digits=6&period=30';

describe('QrCode（RV1-003：1モジュールは整数の画素・4 px 以上）', () => {
  it('modulePixels：希望の大きさに収まる整数。ただし最小は 4 px', () => {
    expect(modulePixels(33, 192)).toBe(5);
    expect(modulePixels(73, 192)).toBe(MIN_MODULE_PX); // 192/73 = 2.6 → 最小の 4
    expect(Number.isInteger(modulePixels(41, 300))).toBe(true);
  });

  it('実際の長さの URI：SVG の大きさ＝全モジュール数 × 整数の画素（4 px 以上）', () => {
    render(<QrCode value={URI} alt="QR" fallback="x" />);
    const svg = screen.getByRole('img', { name: 'QR' });
    const total = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
    const width = Number(svg.getAttribute('width'));
    expect(width % total).toBe(0);
    expect(width / total).toBeGreaterThanOrEqual(4);
  });

  it('長すぎて作れないときは代替の文言を出す', () => {
    render(<QrCode value={'a'.repeat(3000)} alt="QR" fallback="作れません" />);
    expect(screen.getByRole('alert')).toHaveTextContent('作れません');
  });
});
