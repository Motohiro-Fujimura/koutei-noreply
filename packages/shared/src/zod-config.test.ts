import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import './index.js';

describe('zod の JIT 無効（CSP 対応）', () => {
  it('jitless が有効で、解析は通常どおり動く', () => {
    expect(z.config().jitless).toBe(true);
    const s = z.object({ a: z.string().min(1), b: z.number().int() });
    expect(s.parse({ a: 'x', b: 1 })).toEqual({ a: 'x', b: 1 });
    expect(s.safeParse({ a: '', b: 1.5 }).success).toBe(false);
  });

  it('性能の影響が小さい（5,000 件の解析が 1 秒未満）', () => {
    const s = z.object({
      name: z.string().min(1).max(100),
      n: z.number().int(),
      tags: z.array(z.string()),
    });
    const t0 = performance.now();
    for (let i = 0; i < 5000; i++) s.parse({ name: `タスク${i}`, n: i, tags: ['a', 'b'] });
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
