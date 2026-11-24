/**
 * シナリオごとの専用データの作成（API 経由）。標準データ（seed）を壊さないよう、各 TC が自分のプロジェクトを作る。
 * 名前は実行ごとに重複しないよう、接尾辞（UUID の先頭 8 文字）を付ける。
 */
import { randomUUID } from 'node:crypto';
import type { Api } from './api.js';
import type { AccountKey, SeedState } from './accounts.js';
import { sql } from './db.js';
import { jstDate } from './time.js';

export function uniq(label: string): string {
  return `${label}${randomUUID().slice(0, 8)}`;
}

export async function userId(loginId: string): Promise<string> {
  const rows = await sql(`SELECT id FROM users WHERE login_id = $1`, [loginId]);
  const id = rows[0]?.['id'];
  if (typeof id !== 'string') throw new Error(`利用者 ${loginId} がありません`);
  return id;
}

export async function accountId(state: SeedState, key: AccountKey): Promise<string> {
  return userId(state.accounts[key].loginId);
}

export async function categoryId(name = '新規開発'): Promise<string> {
  const rows = await sql(`SELECT id FROM categories WHERE name = $1 AND deleted_at IS NULL`, [
    name,
  ]);
  const id = rows[0]?.['id'];
  if (typeof id !== 'string') throw new Error(`区分 ${name} がありません`);
  return id;
}

export async function statusId(name: string): Promise<string> {
  const rows = await sql(`SELECT id FROM statuses WHERE name = $1 AND deleted_at IS NULL`, [name]);
  const id = rows[0]?.['id'];
  if (typeof id !== 'string') throw new Error(`状態 ${name} がありません`);
  return id;
}

export interface MadeProject {
  id: string;
  name: string;
}

/** プロジェクトを作り、メンバーを加える（管理者のセッションの Api で）。 */
export async function makeProject(
  api: Api,
  state: SeedState,
  name: string,
  members: AccountKey[] = [],
): Promise<MadeProject> {
  const created = await api.ok<{ id: string }>('POST', '/projects', {
    name,
    categoryId: await categoryId(),
  });
  for (const m of members) {
    await api.ok('POST', `/projects/${created.id}/members`, { userId: await accountId(state, m) });
  }
  return { id: created.id, name };
}

export interface TaskInput {
  name: string;
  status?: string;
  processId?: string | null;
  plannedStartDate?: string | null;
  plannedEndDate?: string | null;
  plannedHours?: string | null;
  actualHours?: string | null;
  plannedAssigneeId?: string | null;
  actualAssigneeId?: string | null;
  progress?: number;
  actualStartAt?: string | null;
  actualEndAt?: string | null;
  memo?: string | null;
}

export async function makeTask(
  api: Api,
  projectId: string,
  t: TaskInput,
): Promise<{ id: string; version: number }> {
  const { status, ...rest } = t;
  const body: Record<string, unknown> = { projectId, ...rest };
  if (status !== undefined) body['statusId'] = await statusId(status);
  return api.ok<{ id: string; version: number }>('POST', '/tasks', body);
}

/** JST の「今日」から days 日ずらした日付（YYYY-MM-DD）。seed と同じ関数（support/time.ts）。 */
export const jst = jstDate;

/** タスク名（実行内で一意なもの）から ID を引く。 */
export async function taskIdByName(name: string, projectId?: string): Promise<string> {
  const rows = await sql(
    `SELECT id FROM tasks WHERE name = $1 AND deleted_at IS NULL AND ($2::uuid IS NULL OR project_id = $2::uuid)`,
    [name, projectId ?? null],
  );
  const id = rows[0]?.['id'];
  if (typeof id !== 'string') throw new Error(`タスク ${name} がありません`);
  return id;
}

/**
 * 大量のタスクを SQL で一度に入れる（E2E 専用 DB のみ。API で 1,000 件以上を作ると時間がかかるため）。
 * 名前は `${prefix}-0001` から。状態は先頭の状態。作成者は管理者。
 */
export async function bulkTasks(projectId: string, prefix: string, count: number): Promise<void> {
  await sql(
    `INSERT INTO tasks (project_id, name, status_id, sort_key, progress, created_by, updated_by)
     SELECT $1::uuid, $2 || '-' || lpad(g::text, 4, '0'),
            (SELECT id FROM statuses WHERE deleted_at IS NULL ORDER BY sort_order LIMIT 1),
            'z' || lpad(g::text, 8, '0'), 0,
            (SELECT id FROM users WHERE login_id = 'e2e-admin'), (SELECT id FROM users WHERE login_id = 'e2e-admin')
       FROM generate_series(1, $3::int) AS g`,
    [projectId, prefix, count],
  );
}
