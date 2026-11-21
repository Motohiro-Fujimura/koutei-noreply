import { describe, expect, it } from 'vitest';
import { buildIdMetaPlugin, resolveBuildId } from './build-id';

describe('resolveBuildId', () => {
  it('未設定・空は dev', () => {
    expect(resolveBuildId(undefined)).toBe('dev');
    expect(resolveBuildId('')).toBe('dev');
  });
  it('指定された値を使う', () => {
    expect(resolveBuildId('2026.11.19-abc123')).toBe('2026.11.19-abc123');
  });
  it('HTML・JS を壊しうる文字は拒否する', () => {
    expect(() => resolveBuildId('a"><script>')).toThrow();
    expect(() => resolveBuildId('a b')).toThrow();
    expect(() => resolveBuildId('x'.repeat(65))).toThrow();
  });
});

describe('buildIdMetaPlugin', () => {
  it('head に meta だけを出す（インラインのスクリプト・スタイルなし）', () => {
    const hook = buildIdMetaPlugin('b9').transformIndexHtml as () => unknown;
    expect(hook()).toEqual([
      { tag: 'meta', attrs: { name: 'build-id', content: 'b9' }, injectTo: 'head' },
    ]);
  });
});
