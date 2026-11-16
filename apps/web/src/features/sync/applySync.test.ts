import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { ACTIVE_NOTICES_KEY } from '../../components/NoticeBanner';
import { SESSION_QUERY_KEY } from '../../api/session';
import { SETTINGS_KEY } from '../settings/api';
import { applyShared, planSync, reflectViews } from './applySync';
import { normalizeChanges, type SyncResponse } from './types';

function resp(changes: Partial<SyncResponse['changes']> = {}, over: Partial<SyncResponse> = {}) {
  return {
    cursor: 11,
    reset: false,
    today: '2026-11-14',
    buildId: 'b1',
    sessionIdleExpiresAt: '2026-11-14T11:32:15+09:00',
    ...over,
    changes: normalizeChanges(changes),
  } satisfies SyncResponse;
}

describe('変更確認の応答から取り直しを決める（API 4.8）', () => {
  it('変更がなければ何も取り直さない', () => {
    const p = planSync(resp(), '2026-11-14');
    expect(p.views).toBe(false);
    expect(p.everything).toBe(false);
    expect(p.keys).toEqual([]);
  });

  it('タスクの変更・削除は、ビューと、そのタスクの詳細・履歴のキーを取り直す', () => {
    const p = planSync(
      resp({ tasks: { changed: ['t1'], deleted: ['t2'], overflow: false } }),
      null,
    );
    expect(p.views).toBe(true);
    expect(p.keys).toContainEqual(['task', 't1']);
    expect(p.keys).toContainEqual(['task', 't2']);
    expect(p.taskIds).toEqual(['t1']);
    expect(p.deletedTaskIds).toEqual(['t2']);
  });

  it('変更が多すぎる（overflow）ときは、開いている詳細・履歴（[task]）を前方一致で取り直す（RV4-004）', () => {
    const p = planSync(resp({ tasks: { changed: [], deleted: [], overflow: true } }), null);
    expect(p.keys).toContainEqual(['task']);
    const c = new QueryClient();
    c.setQueryData(['task', 'a'], {});
    c.setQueryData(['task', 'a', 'history'], {});
    applyShared(c, p);
    expect(c.getQueryState(['task', 'a'])?.isInvalidated).toBe(true);
    expect(c.getQueryState(['task', 'a', 'history'])?.isInvalidated).toBe(true);
  });

  it('お知らせは notices、設定は settings で取り直す（SEC-070 ④）', () => {
    const n = planSync(resp({ global: ['notices'] }), null);
    expect(n.keys).toContainEqual(ACTIVE_NOTICES_KEY);
    expect(n.views).toBe(false);
    const s = planSync(resp({ global: ['statuses'] }), null);
    expect(s.keys).toContainEqual(SETTINGS_KEY);
    expect(s.views).toBe(true);
    const u = planSync(resp({ global: ['users'] }), null);
    expect(u.keys).toContainEqual(['users', 'directory']);
  });

  it('メンバーとしての所属が変わったとき（mine）・巻き戻り（reset）は全部取り直す', () => {
    expect(
      planSync(resp({ members: { changedProjectIds: [], mine: true } }), null).everything,
    ).toBe(true);
    expect(planSync(resp({}, { reset: true }), null).everything).toBe(true);
  });

  it('メンバーの変更は、そのプロジェクトのメンバーの一覧だけを取り直す', () => {
    const p = planSync(resp({ members: { changedProjectIds: ['p1'], mine: false } }), null);
    expect(p.keys).toContainEqual(['project', 'p1', 'members']);
    expect(p.views).toBe(false);
  });

  it('変更が多すぎる（overflow）ときはビューを全部取り直す', () => {
    const p = planSync(resp({ tasks: { changed: [], deleted: [], overflow: true } }), null);
    expect(p.views).toBe(true);
  });

  it('日付が変わったら期限の強調を更新するためビューを取り直す', () => {
    expect(planSync(resp({}, { today: '2026-11-15' }), '2026-11-14').todayChanged).toBe(true);
    expect(planSync(resp({}, { today: '2026-11-15' }), '2026-11-14').views).toBe(true);
    expect(planSync(resp({}, { today: '2026-11-14' }), '2026-11-14').todayChanged).toBe(false);
  });

  it('未知の global の名前は無視する（API 2.4）', () => {
    const p = planSync(resp({ global: ['unknown-future'] as never }), null);
    expect(p.views).toBe(false);
    expect(p.keys).toEqual([]);
  });

  it('応答の欠けは空として扱う', () => {
    const c = normalizeChanges(undefined);
    expect(c.tasks.changed).toEqual([]);
    expect(c.members.mine).toBe(false);
  });
});

describe('取り直しの実行', () => {
  function client() {
    const c = new QueryClient();
    c.setQueryData(SESSION_QUERY_KEY, { s: 1 });
    c.setQueryData(ACTIVE_NOTICES_KEY, { items: [] });
    c.setQueryData(SETTINGS_KEY, { a: 1 });
    c.setQueryData(['tasks', 'list', 'x'], { a: 1 });
    return c;
  }
  const stale = (c: QueryClient, key: readonly unknown[]) =>
    c.getQueryState(key as never)?.isInvalidated === true;

  it('決めたキーだけを無効にする', () => {
    const c = client();
    applyShared(c, planSync(resp({ global: ['notices'] }), null));
    expect(stale(c, ACTIVE_NOTICES_KEY)).toBe(true);
    expect(stale(c, SETTINGS_KEY)).toBe(false);
    expect(stale(c, SESSION_QUERY_KEY)).toBe(false);
  });

  it('全部取り直すときも、セッションと、ビュー（画面が自分で取り直す）は残す', () => {
    const c = client();
    applyShared(c, planSync(resp({}, { reset: true }), null));
    expect(stale(c, SETTINGS_KEY)).toBe(true);
    expect(stale(c, ACTIVE_NOTICES_KEY)).toBe(true);
    expect(stale(c, SESSION_QUERY_KEY)).toBe(false);
    expect(stale(c, ['tasks', 'list', 'x'])).toBe(false);
  });

  it('ビューの取り直しは tasks 配下をまとめて無効にする', async () => {
    const c = client();
    await reflectViews(c);
    expect(stale(c, ['tasks', 'list', 'x'])).toBe(true);
    expect(stale(c, SETTINGS_KEY)).toBe(false);
  });
});
