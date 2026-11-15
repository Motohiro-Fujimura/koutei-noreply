import { describe, expect, it } from 'vitest';
import { accessOf, allowedRoles, PERMISSIONS, permissionOf } from './permissions.js';

describe('権限表（API 2.8）', () => {
  it('番号・（メソッド，パス）が重複しない。パスは / で始まり /api を含まない', () => {
    expect(new Set(PERMISSIONS.map((p) => p.id)).size).toBe(PERMISSIONS.length);
    expect(new Set(PERMISSIONS.map((p) => `${p.method} ${p.path}`)).size).toBe(PERMISSIONS.length);
    for (const p of PERMISSIONS) {
      expect(p.path.startsWith('/')).toBe(true);
      expect(p.path.startsWith('/api')).toBe(false);
    }
  });

  it('管理者はどの行でも実行できる（公開の1行を含む）', () => {
    for (const p of PERMISSIONS) expect(p.admin).not.toBe('deny');
  });

  it('管理者だけの API：作成・編集・削除・メンバー・設定の変更・お知らせの管理（API 2.8）', () => {
    const adminOnly = [
      20, 22, 23, 24, 26, 27, 29, 30, 31, 32, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 65,
      66,
    ];
    for (const id of adminOnly) {
      expect(accessOf(id as 20, 'member'), `#${id}`).toBe('deny');
      expect(accessOf(id as 20, 'viewer'), `#${id}`).toBe('deny');
      expect(allowedRoles(id as 20)).toEqual(['admin']);
    }
  });

  it('参照：プロジェクト・メンバー・工程はメンバーの範囲（○(M)）、設定は全員、お知らせの表示は公開', () => {
    for (const id of [19, 21, 25, 28] as const) {
      expect(permissionOf(id)).toMatchObject({
        admin: 'allow',
        member: 'member',
        viewer: 'member',
      });
      expect(allowedRoles(id)).toEqual(['admin', 'member', 'viewer']);
    }
    expect(permissionOf(44)).toMatchObject({ admin: 'allow', member: 'allow', viewer: 'allow' });
    expect(permissionOf(8).public).toBe(true);
    expect(permissionOf(20).public).toBeUndefined();
  });

  it('表にない番号は例外', () => {
    expect(() => permissionOf(9999 as 20)).toThrow();
  });
});
