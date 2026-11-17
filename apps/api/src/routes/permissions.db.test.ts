/**
 * 権限表（@app/shared の permissions.ts。API 2.8）の全セル × 3権限の試験（NFR-010・REQ-005）。
 * 表の1行ごとに、管理者・担当者・閲覧者・未ログイン・制限状態・CSRF なし・再認証で、実際のアプリが表のとおり
 * 応じることを確かめる。表に API を足すと、この試験に自動で加わる（ルートの宣言が表とずれていれば失敗する）。
 * インクリメント3で、インクリメント1の #1〜#7・#9〜#18・#64 も表に移し、同じ試験の対象にした（RV2-005(c)）。
 * インクリメント4で #39・#40・#42・#43・#57 を加えた（#57 は `?since=0` を付けて呼ぶ。操作に数えない `activity: none` は
 * sync.db.test.ts で確かめる）。
 *
 *  - ×（deny）          ：403 FORBIDDEN（対象が存在するかにかかわらず同じ）
 *  - ○（allow）         ：403 にならない（何も変更しない要求を送る）
 *  - ○(M)（member）     ：メンバーでないプロジェクトは 404 NOT_FOUND、メンバーなら成功
 *  - 公（public）       ：認証なしで通る（401・403 にならない）
 *  - states            ：許す状態でなければ、状態別の 403（`ok` なら FORBIDDEN）
 *  - reauth（true）     ：再認証がなければ 403 REAUTH_REQUIRED
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, type PermissionEntry, type SessionState, type UserRole } from '@app/shared';
import { declaredV1Routes, LEGACY_ROUTE_POLICIES } from '../auth/permission-policy.js';
import {
  call,
  createTestApp,
  createUser,
  login,
  loginAdmin,
  type LoggedIn,
  type TestApp,
} from '../test-support/db-app.js';
import {
  api,
  expectProblem,
  newAdmin,
  newUser,
  uniqueName,
  uploadCsv,
  type Actor,
} from '../test-support/api.js';

let t: TestApp;
const actors = {} as Record<UserRole, Actor>;
const NO_SUCH = '00000000-0000-4000-8000-000000000000';
let ids: Record<string, string>;

type Restricted = Exclude<SessionState, 'ok'>;
const RESTRICTION_CODE: Record<Restricted, string> = {
  mfa_verification_required: 'MFA_VERIFICATION_REQUIRED',
  password_change_required: 'PASSWORD_CHANGE_REQUIRED',
  mfa_enrollment_required: 'MFA_ENROLLMENT_REQUIRED',
};

beforeAll(async () => {
  t = await createTestApp();
  actors.admin = await newAdmin(t);
  actors.member = await newUser(t, 'member');
  actors.viewer = await newUser(t, 'viewer');

  const category = await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } });
  const project = await api(t, 'POST', '/projects', actors.admin.l, {
    name: uniqueName('権限表'),
    categoryId: category.id,
  });
  const projectId = project.body.id as string;
  const process = await api(t, 'POST', `/projects/${projectId}/processes`, actors.admin.l, {
    name: '工程',
  });
  const status = await t.owner.status.findFirstOrThrow({
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  const notice = await api(t, 'POST', '/notices', actors.admin.l, {
    body: '権限表の試験',
    displayFrom: new Date(Date.now() - 3_600_000).toISOString(),
    displayUntil: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const task = await api(t, 'POST', '/tasks', actors.admin.l, {
    projectId,
    name: '権限表のタスク',
  });
  const target = await newUser(t, 'member'); // ユーザー管理の対象（何も変更しない要求だけを送る）
  // CSV の取り込み（#60〜#63 の対象。管理者本人のもの。#63 の試験で破棄される）
  const imported = await uploadCsv(
    t,
    actors.admin.l,
    ['案件区分,案件名,タスク', `${category.name},${uniqueName('権限表取込')},取り込み`, ''].join(
      '\n',
    ),
  );
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  ids = {
    projectId,
    processId: process.body.id as string,
    statusId: status.id,
    categoryId: category.id,
    noticeId: notice.body.id as string,
    taskId: task.body.id as string,
    userId: target.user.id,
    importId: imported.body.id as string,
  };
});
afterAll(async () => {
  // 自分が作ったお知らせ・タスクだけを消す（他の試験の行に触れない。RV2-006）。
  await t.owner.notice.deleteMany({ where: { id: ids['noticeId'] as string } });
  await t.owner.task.deleteMany({ where: { projectId: ids['projectId'] as string } });
  await t.close();
});

/** `{id}` の意味は、パスの形から決める（/projects/{id}…＝プロジェクト、/tasks/{id}＝タスクなど）。 */
function resolve(entry: PermissionEntry, existing: boolean): string {
  const target = (kind: string): string => (existing ? (ids[kind] as string) : NO_SUCH);
  const p = entry.path;
  const idKind = p.startsWith('/projects')
    ? 'projectId'
    : p.startsWith('/processes')
      ? 'processId'
      : p.startsWith('/tasks')
        ? 'taskId'
        : p.startsWith('/users')
          ? 'userId'
          : p.startsWith('/csv-imports')
            ? 'importId'
            : p.startsWith('/settings/statuses')
              ? 'statusId'
              : p.startsWith('/settings/categories')
                ? 'categoryId'
                : 'noticeId';
  const path = p.replace('{id}', target(idKind)).replace('{userId}', NO_SUCH);
  // #57 GET /sync は since が必須（クエリ）。ほかの GET は空のクエリで通る。
  return entry.id === 57 ? `${path}?since=0` : path;
}

/** 拒否・未認証などを確かめる要求の本文（空。何も変更しない）。 */
const bodyOf = (entry: PermissionEntry): unknown =>
  entry.method === 'GET' || entry.method === 'DELETE' ? undefined : {};

/**
 * 成功を確かめる要求の本文。タスクの登録・編集・移動は、有効な本文でないと 404 の確認（メンバーの範囲）に届かない。
 * 編集・移動は現在の版を読んで送る（何も変更しない・または末尾へ動かすだけ）。
 */
async function validBodyOf(entry: PermissionEntry): Promise<unknown> {
  if (entry.id === 34) return { projectId: ids['projectId'], name: uniqueName('権限表') };
  if (entry.id === 36 || entry.id === 37) {
    const cur = await api(t, 'GET', `/tasks/${ids['taskId']}`, actors.admin.l);
    return entry.id === 36
      ? { version: cur.body.version }
      : { version: cur.body.version, statusId: ids['statusId'] };
  }
  return bodyOf(entry);
}

const ENTRIES: readonly PermissionEntry[] = PERMISSIONS;
const label = (e: PermissionEntry) => `#${e.id} ${e.method} ${e.path}`;
const allowedStates = (e: PermissionEntry): readonly SessionState[] => e.states ?? ['ok'];

/** 管理者の制限状態のセッション（要求ごとに新しく作る。ログアウトなどセッションを消す API があるため）。 */
async function restrictedAdmin(state: 'mfa_verification_required' | 'mfa_enrollment_required') {
  return login(
    t,
    await createUser(
      t,
      state === 'mfa_verification_required' ? { role: 'admin', enrolled: true } : { role: 'admin' },
    ),
  );
}

/** そのロールのセッション。ログアウト（#2）はセッションを消すので、要求ごとに新しい利用者で作る。 */
async function sessionFor(entry: PermissionEntry, role: UserRole): Promise<LoggedIn> {
  if (entry.id !== 2) return actors[role].l;
  if (role === 'admin') return (await newAdmin(t)).l;
  return (await newUser(t, role)).l;
}

describe('表と実際のルートの対応', () => {
  it('表の全行に、同じメソッド・パスのルートがある。番号・（メソッド，パス）は重複しない', () => {
    const keys = new Set<string>();
    const idsSeen = new Set<number>();
    for (const e of PERMISSIONS) {
      const url = `/api/v1${e.path.replace(/\{(\w+)\}/g, ':$1')}`;
      expect(t.app.hasRoute({ method: e.method, url }), label(e)).toBe(true);
      keys.add(`${e.method} ${e.path}`);
      idsSeen.add(e.id);
    }
    expect(keys.size).toBe(PERMISSIONS.length);
    expect(idsSeen.size).toBe(PERMISSIONS.length);
  });
});

describe.each(ENTRIES.map((e) => [label(e), e] as const))('%s', (_name, entry) => {
  const roles = ['admin', 'member', 'viewer'] as const;

  it.each(roles)('%s：表のとおりの結果', async (role) => {
    const access = entry[role];
    const sess = await sessionFor(entry, role);
    const run = async (existing: boolean, valid = false) =>
      api(
        t,
        entry.method,
        resolve(entry, existing),
        sess,
        valid ? await validBodyOf(entry) : bodyOf(entry),
      );

    if (entry.public === true) {
      // 公開（ログインなど）：セッションがあっても通る。入力が空なら 400 になるだけ（401・403 にならない）。
      const r = await run(true);
      expect([401, 403]).not.toContain(r.status);
      return;
    }
    if (!allowedStates(entry).includes('ok')) {
      // 状態が ok のまま呼べない API（#5：第二要素の確認）は、ロールにかかわらず 403 FORBIDDEN。
      for (const existing of [true, false]) {
        expectProblem(await run(existing), 403, 'FORBIDDEN');
      }
      return;
    }
    if (access === 'deny') {
      // 対象が存在してもしなくても、同じ 403（存在を探らせない）。
      for (const existing of [true, false]) {
        expectProblem(await run(existing), 403, 'FORBIDDEN');
      }
      return;
    }
    if (access === 'allow') {
      const r = await run(true, true);
      expect(r.status, `${label(entry)} ${role}: ${JSON.stringify(r.body)}`).not.toBe(403);
      expect(r.status).not.toBe(401);
      if (entry.method === 'GET') expect(r.status).toBe(200);
      return;
    }
    // member（○(M)）：一覧（パスに {id} がなく GET）は自分の範囲を 200 で返す。個別・登録はメンバーでなければ 404。
    if (!entry.path.includes('{id}') && entry.method === 'GET') {
      expect((await run(true)).status).toBe(200);
      return;
    }
    const actor = actors[role];
    const asMember = async (existing: boolean) => run(existing, true);
    if (entry.id === 34) {
      // 登録：本文の projectId で対象が決まる。メンバーでなければ 404、メンバーなら 201。
      expectProblem(await asMember(true), 404, 'NOT_FOUND');
    } else {
      expectProblem(await run(true), 404, 'NOT_FOUND'); // メンバーではない
      expectProblem(await run(false), 404, 'NOT_FOUND'); // 存在しない（上と区別できない）
    }
    const added = await api(t, 'POST', `/projects/${ids['projectId']}/members`, actors.admin.l, {
      userId: actor.user.id,
    });
    expect([200, 201]).toContain(added.status);
    const ok = await asMember(true);
    expect([200, 201], `${label(entry)} ${role}: ${JSON.stringify(ok.body)}`).toContain(ok.status);
    // 後始末：次の役割・他の行の「メンバーではない」の前提を戻す。
    expect(
      (
        await api(
          t,
          'DELETE',
          `/projects/${ids['projectId']}/members/${actor.user.id}`,
          actors.admin.l,
        )
      ).status,
    ).toBe(204);
  });

  it('未ログイン：公開は通る（401・403 にならない）、ログアウトは 204、ほかは 401 UNAUTHENTICATED', async () => {
    const r = await call(t, {
      method: entry.method,
      url: `/api/v1${resolve(entry, true)}`,
      ...(bodyOf(entry) === undefined ? {} : { body: bodyOf(entry) }),
    });
    if (entry.public === true) expect([401, 403]).not.toContain(r.status);
    else if (entry.optionalSession === true) expect(r.status).toBe(204);
    else expectProblem(r, 401, 'UNAUTHENTICATED');
  });

  it('制限状態（初期パスワードのまま）：許す状態でなければ 403 PASSWORD_CHANGE_REQUIRED', async () => {
    const u = await createUser(t, { role: 'member', mustChangePassword: true });
    const l = await login(t, u);
    const r = await api(t, entry.method, resolve(entry, true), l, bodyOf(entry));
    if (entry.public === true) expect([401, 403]).not.toContain(r.status);
    else if (allowedStates(entry).includes('password_change_required')) {
      expect(r.status, JSON.stringify(r.body)).not.toBe(403);
      expect(r.status).not.toBe(401);
    } else expectProblem(r, 403, 'PASSWORD_CHANGE_REQUIRED');
  });

  // GET は CSRF の対象外・公開は CSRF のトークンを持たない（Origin の検査だけ）ので、出さない（RV2-005 (b)）。
  it.skipIf(entry.method === 'GET' || entry.public === true)(
    'CSRF トークンなしの変更は、権限の判定より前に 403 CSRF_TOKEN_INVALID（管理者でも）',
    async () => {
      // 許す状態のセッションで送る（状態の判定は CSRF より前。#5 は第二要素の確認待ちのセッションが要る）。
      const sid = allowedStates(entry).includes('ok')
        ? actors.admin.l.sid
        : (await restrictedAdmin('mfa_verification_required')).sid;
      const r = await call(t, {
        method: entry.method,
        url: `/api/v1${resolve(entry, true)}`,
        sid,
        ...(bodyOf(entry) === undefined ? {} : { body: bodyOf(entry) }),
      });
      expectProblem(r, 403, 'CSRF_TOKEN_INVALID');
    },
  );

  // 管理者でも、第二要素の確認・登録の前は書き込みの権限を持たない（API 2.7。RV2-005 (a)）。
  it.each(['mfa_verification_required', 'mfa_enrollment_required'] as const)(
    '管理者の制限状態 %s：許す状態なら通り、そうでなければ状態別の 403',
    async (state) => {
      const l = await restrictedAdmin(state);
      const r = await api(t, entry.method, resolve(entry, true), l, bodyOf(entry));
      if (entry.public === true) expect([401, 403]).not.toContain(r.status);
      else if (allowedStates(entry).includes(state)) {
        expect(r.status, `${label(entry)}: ${JSON.stringify(r.body)}`).not.toBe(403);
        expect(r.status).not.toBe(401);
      } else expectProblem(r, 403, RESTRICTION_CODE[state]);
    },
  );

  // 再認証（SEC-007）：ガードが要求する API（reauth: true）は、再認証がなければ 403 REAUTH_REQUIRED。
  it.skipIf(entry.reauth !== true)(
    '再認証がなければ 403 REAUTH_REQUIRED（直近5分以内の再認証があれば通る）',
    async () => {
      const u = await createUser(t, { role: 'admin', enrolled: true });
      const l = await loginAdmin(t, u);
      // 第二要素の確認の直後は再認証済み → 通る（本文が空なので 400 など。REAUTH_REQUIRED ではない）
      const fresh = await api(t, entry.method, resolve(entry, true), l, bodyOf(entry));
      expect(fresh.body?.code, JSON.stringify(fresh.body)).not.toBe('REAUTH_REQUIRED');
      await t.owner.session.updateMany({ where: { userId: u.id }, data: { reauthAt: null } });
      expectProblem(
        await api(t, entry.method, resolve(entry, true), l, bodyOf(entry)),
        403,
        'REAUTH_REQUIRED',
      );
      // 再認証が要る API でも、担当者・閲覧者は再認証の前に 403 FORBIDDEN（権限が先）
      expectProblem(
        await api(t, entry.method, resolve(entry, true), actors.member.l, bodyOf(entry)),
        403,
        'FORBIDDEN',
      );
    },
  );
});

describe('SEC-072：登録した全ルートの宣言は、権限表（policyFor）から来ている', () => {
  it('/api/v1 の全ルート ＝ 権限表の全行。重複も漏れもなく、許可一覧は空（B-58）', () => {
    const routes = declaredV1Routes();
    const fromTable = [...routes].filter(([, v]) => v.fromTable).map(([k]) => k);
    const others = [...routes].filter(([, v]) => !v.fromTable).map(([k]) => k);

    const tableKeys = PERMISSIONS.map(
      (e) => `${e.method} /api/v1${e.path.replace(/\{(\w+)\}/g, ':$1')}`,
    );
    expect(fromTable.sort()).toEqual([...tableKeys].sort());
    // 表を通さないルートは1つもない（インクリメント1の分も表に移した）
    expect(others).toEqual([]);
    expect(LEGACY_ROUTE_POLICIES.size).toBe(0);
  });

  it('権限表に載せた番号は、API 一覧（66本）のすべて。載っていない番号はない（インクリメント5で #58〜#63 を加えた）', () => {
    const have: number[] = PERMISSIONS.map((e) => e.id).sort((a, b) => a - b);
    const missing = Array.from({ length: 66 }, (_, i) => i + 1).filter((n) => !have.includes(n));
    expect(missing).toEqual([]);
  });
});
