import { beforeEach, describe, expect, it } from 'vitest';
import { clearOwnWrites, isOwnWrite, OWN_WRITE_TTL_MS, recordOwnWrite } from './ownWrites';

beforeEach(() => clearOwnWrites());

describe('自分の書き込みの記録（RV4-002・003）', () => {
  it('版が同じなら自分の変更。他の人がさらに変えて版が進んでいれば違う', () => {
    recordOwnWrite('t1', 6);
    expect(isOwnWrite('t1', 6)).toBe(true);
    expect(isOwnWrite('t1', 7)).toBe(false);
    expect(isOwnWrite('t2', 6)).toBe(false);
  });

  it('60秒を過ぎたら記録は効かない', () => {
    const t0 = 1_000_000;
    recordOwnWrite('t1', 6, t0);
    expect(isOwnWrite('t1', 6, t0 + OWN_WRITE_TTL_MS)).toBe(true);
    expect(isOwnWrite('t1', 6, t0 + OWN_WRITE_TTL_MS + 1)).toBe(false);
  });

  it('削除は版 null で記録する', () => {
    recordOwnWrite('t1', null);
    expect(isOwnWrite('t1', null)).toBe(true);
    expect(isOwnWrite('t1', 3)).toBe(false);
  });
});
