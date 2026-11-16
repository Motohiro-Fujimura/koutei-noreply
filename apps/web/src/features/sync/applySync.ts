import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { runInBackground } from '../../api/client';
import { ACTIVE_NOTICES_KEY } from '../../components/NoticeBanner';
import { SESSION_QUERY_KEY } from '../../api/session';
import { SETTINGS_KEY } from '../settings/api';
import { taskKey } from '../tasks/api';
import type { SyncResponse } from './types';

/** 一覧・かんばん・ガント・ダッシュボードのキャッシュの共通の先頭（`['tasks', 種類, …]`） */
export const VIEWS_KEY: QueryKey = ['tasks'];

export interface SyncPlan {
  /** セッション以外をすべて取り直す（`reset`・メンバーとしての所属の増減） */
  everything: boolean;
  /** 表示中のビューを取り直す */
  views: boolean;
  /** 取り直すキー（前方一致） */
  keys: QueryKey[];
  /** 日付が変わった（期限の強調を更新する） */
  todayChanged: boolean;
  /** 変わったタスクの ID（強調・個別の取り直しの対象） */
  taskIds: string[];
  deletedTaskIds: string[];
}

const GLOBAL_VIEW_NAMES = ['statuses', 'categories', 'settings', 'users'];

/**
 * 変更確認の応答から、何を取り直すかを決める（設計 API 4.8・画面 5.3）。画面に依存しない純粋な関数。
 * `lastToday` は前回までの当日の日付（日付が変わったかの判定。なければ比べない）。
 */
export function planSync(resp: SyncResponse, lastToday: string | null): SyncPlan {
  const c = resp.changes;
  const keys: QueryKey[] = [];
  const global = new Set<string>(c.global);
  const todayChanged = lastToday !== null && resp.today !== lastToday;

  if (global.has('notices')) keys.push(ACTIVE_NOTICES_KEY);
  if (['statuses', 'categories', 'settings'].some((g) => global.has(g))) {
    keys.push(SETTINGS_KEY);
    keys.push(['projects']);
  }
  if (global.has('users')) keys.push(['users', 'directory']);
  for (const id of c.members.changedProjectIds) keys.push(['project', id, 'members']);
  if (c.processes.changed.length > 0 || c.processes.deleted.length > 0) {
    keys.push(['project']);
  }
  if (c.projects.changed.length > 0) keys.push(['projects'], ['project']);
  for (const id of c.tasks.changed) keys.push(taskKey(id));
  for (const id of c.tasks.deleted) keys.push(taskKey(id));
  // 変更が多すぎる（overflow）ときは ID が来ない。開いている詳細・履歴は前方一致で全部無効にする（RV4-004）
  if (c.tasks.overflow) keys.push(['task']);

  const everything = resp.reset || c.members.mine;
  const views =
    everything ||
    todayChanged ||
    c.tasks.overflow ||
    c.tasks.changed.length > 0 ||
    c.tasks.deleted.length > 0 ||
    c.processes.changed.length > 0 ||
    c.processes.deleted.length > 0 ||
    c.projects.changed.length > 0 ||
    c.global.some((g) => GLOBAL_VIEW_NAMES.includes(g));

  return {
    everything,
    views,
    keys,
    todayChanged,
    taskIds: c.tasks.changed,
    deletedTaskIds: c.tasks.deleted,
  };
}

/**
 * 画面に依存しない取り直し（設定・お知らせ・名簿・メンバー・開いているタスクなど）。
 * ビューそのもの（一覧・かんばん・ガント・ダッシュボード）の取り直しは、各画面が `reflectViews` で行う
 * （取り直しのあとの強調・「条件に合わなくなりました」の印のため）。
 */
export function applyShared(client: QueryClient, plan: SyncPlan): void {
  // 取り直しは背景の要求（操作に数えない。RV4-001）
  runInBackground(() => {
    if (plan.everything) {
      void client.invalidateQueries({
        predicate: (q) => q.queryKey[0] !== SESSION_QUERY_KEY[0] && q.queryKey[0] !== 'tasks',
      });
      return;
    }
    for (const key of plan.keys) void client.invalidateQueries({ queryKey: key });
  });
}

/** 表示中のビューを取り直す。取り直しが終わったら解決する（失敗しても投げない） */
export function reflectViews(client: QueryClient): Promise<void> {
  return runInBackground(() => client.invalidateQueries({ queryKey: VIEWS_KEY })).then(
    () => undefined,
    () => undefined,
  );
}
