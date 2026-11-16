import { describe, expect, it } from 'vitest';
import { SESSION_STATES } from './constants.js';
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
      5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 20, 22, 23, 24, 26, 27, 29, 30, 31, 32, 38, 40,
      45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 64, 65, 66,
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

  it('タスク：参照は ○(M)、登録・編集・移動は担当者が ○(M)・閲覧者が ×、削除は管理者だけ（API 2.8）', () => {
    for (const id of [33, 35, 41, 39, 42, 43, 57] as const) {
      expect(permissionOf(id)).toMatchObject({
        admin: 'allow',
        member: 'member',
        viewer: 'member',
      });
    }
    for (const id of [34, 36, 37] as const) {
      expect(permissionOf(id)).toMatchObject({ admin: 'allow', member: 'member', viewer: 'deny' });
      expect(allowedRoles(id)).toEqual(['admin', 'member']);
    }
    expect(allowedRoles(38)).toEqual(['admin']);
  });

  it('全66本のうち、この増分までに実装した番号が全部ある（#1〜#57 の全部、#64〜#66）', () => {
    const have = new Set(PERMISSIONS.map((p) => p.id));
    const expected = [
      ...Array.from({ length: 38 }, (_, i) => i + 1),
      39,
      40,
      41,
      42,
      43,
      ...Array.from({ length: 14 }, (_, i) => i + 44),
      64,
      65,
      66,
    ];
    expect([...have].sort((a, b) => a - b)).toEqual(expected);
  });

  it('許す状態は SESSION_STATES の部分集合で、既定（省略）は ok だけ。再認証は管理者専用の API にだけ付く', () => {
    for (const p of PERMISSIONS) {
      for (const st of 'states' in p ? p.states : []) expect(SESSION_STATES).toContain(st);
      if ('reauth' in p) expect(p.admin === 'allow' && p.member === 'deny').toBe(true);
    }
    expect(permissionOf(1).public).toBe(true);
    expect(permissionOf(2).optionalSession).toBe(true);
    expect(permissionOf(5)).toMatchObject({ states: ['mfa_verification_required'] });
    expect(permissionOf(4)).toMatchObject({ states: ['password_change_required', 'ok'] });
    expect(permissionOf(3)).toMatchObject({ activity: 'always' });
    expect(permissionOf(57)).toMatchObject({ activity: 'none' }); // ポーリングは無操作の判定を延ばさない
    expect(permissionOf(2)).toMatchObject({ activity: 'none' });
    // 再認証：#15〜#17 はガードが要求、#10・#12〜#14 は内容・対象で決まる（ハンドラ）
    for (const id of [15, 16, 17] as const) expect(permissionOf(id).reauth).toBe(true);
    for (const id of [10, 12, 13, 14] as const) expect(permissionOf(id).reauth).toBe('conditional');
  });

  it('表にない番号は例外', () => {
    expect(() => permissionOf(9999 as 20)).toThrow();
  });
});
