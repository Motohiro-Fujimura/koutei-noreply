import { useMemo } from 'react';
import { encodeQr } from '../lib/qr';

const QUIET_ZONE = 4;
/** 1モジュールの最小の画素数（整数にして、読み取りやすさを保つ。RV1-003） */
export const MIN_MODULE_PX = 4;

/** 1モジュールの画素数：希望の大きさに収まる整数。ただし最小は MIN_MODULE_PX。 */
export function modulePixels(totalModules: number, size: number): number {
  return Math.max(MIN_MODULE_PX, Math.floor(size / totalModules));
}

/**
 * QR コードを SVG で描く（画面内で生成。外部サービス・生 HTML を使わない）。
 * `alt` は代替テキスト（設計 7.3）。生成できないとき（長すぎる等）は `fallback` を出す。
 */
export function QrCode({
  value,
  alt,
  fallback,
  size = 192,
}: {
  value: string;
  alt: string;
  fallback: string;
  size?: number;
}) {
  const matrix = useMemo(() => {
    try {
      return encodeQr(value);
    } catch {
      return null;
    }
  }, [value]);

  if (!matrix) return <p role="alert">{fallback}</p>;

  const n = matrix.length;
  const total = n + QUIET_ZONE * 2;
  const pixels = total * modulePixels(total, size);
  let d = '';
  matrix.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + QUIET_ZONE},${y + QUIET_ZONE}h1v1h-1z`;
    }),
  );

  return (
    <svg
      className="qr-code"
      role="img"
      aria-label={alt}
      width={pixels}
      height={pixels}
      viewBox={`0 0 ${total} ${total}`}
      shapeRendering="crispEdges"
    >
      <rect width={total} height={total} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}
