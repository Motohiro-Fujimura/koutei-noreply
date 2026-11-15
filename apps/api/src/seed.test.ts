import { describe, expect, it } from 'vitest';
import { verify } from '@node-rs/argon2';
import { passwordShapeIssues } from '@app/shared';
import { ARGON2_OPTIONS, generateDevPassword } from '../prisma/seed/dev.js';

describe('開発用 seed のパスワード生成', () => {
  it('24 文字で、パスワード規則（12 文字以上・英字と数字）を満たす', () => {
    for (let i = 0; i < 50; i++) {
      const p = generateDevPassword();
      expect(p).toHaveLength(24);
      expect(passwordShapeIssues(p)).toEqual([]);
    }
  });

  it('実行のたびに異なる値になる（固定値を使わない）', () => {
    const set = new Set(Array.from({ length: 20 }, () => generateDevPassword()));
    expect(set.size).toBe(20);
  });

  it('長さの指定を守り、最短でも英字と数字を含む', () => {
    const p = generateDevPassword(12);
    expect(p).toHaveLength(12);
    expect(passwordShapeIssues(p)).toEqual([]);
  });

  it('Argon2id のパラメータは設計（64 MiB・反復 3・並列 1・出力 32）のとおり', async () => {
    expect(ARGON2_OPTIONS).toMatchObject({
      algorithm: 2,
      memoryCost: 65_536,
      timeCost: 3,
      parallelism: 1,
      outputLen: 32,
    });
    const { hash } = await import('@node-rs/argon2');
    const h = await hash('abcdefgh1234', ARGON2_OPTIONS);
    expect(h.startsWith('$argon2id$v=19$m=65536,t=3,p=1$')).toBe(true);
    expect(await verify(h, 'abcdefgh1234')).toBe(true);
    expect(await verify(h, 'abcdefgh1235')).toBe(false);
    // Argon2id（64 MiB・反復 3）を3回計算するため、負荷が高い環境でも落ちないよう長めにする（RV0-029）。
  }, 60_000);
});
