/**
 * 権限表（@app/shared の permissions.ts。API 2.8）の全セル × 3権限の試験（NFR-010・REQ-005）。
 * 表の1行ごとに、管理者・担当者・閲覧者・未ログイン・制限状態・CSRF なしで、実際のアプリが表のとおり応じることを確かめる。
 * 表に API を足すと、この試験に自動で加わる（ルートの宣言が表とずれていれば失敗する）。
 *
 *  - ×（deny）          ：403 FORBIDDEN（対象が存在するかにかかわらず同じ）
 *  - ○（allow）         ：403 にならない（入力が空の要求は 400 など。何も変更しない要求を送る）
 *  - ○(M)（member）     ：メンバーでないプロジェクトは 404 NOT_FOUND、メンバーなら 200
 *  - 公（public）       ：認証なしで 200
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, type PermissionEntry, type UserRole } from '@app/shared';
import { declaredV1Routes, LEGACY_ROUTE_POLICIES } from '../auth/permission-policy.js';
import {
  call,
  createTestApp,
  createUser,
  login,
  type LoggedIn,
  type TestApp,
} from '../test-support/db-app.js';
import {
  api,
  expectProblem,
  newAdmin,
  newUser,
  uniqueName,
  type Actor,
} from '../test-support/api.js';

let t: TestApp;
const actors = {} as Record<UserRole, Actor>;
const NO_SUCH = '00000000-0000-4000-8000-000000000000';
let ids: Record<string, string>;
/** 管理者の制限状態（RV2-005 (a)）：第二要素の確認待ち・登録待ち。 */
const restricted = {} as Record<'mfa_verification_required' | 'mfa_enrollment_required', LoggedIn>;

beforeAll(async () => {
  t = await createTestApp();
  actors.admin = await newAdmin(t);
  actors.member = await newUser(t, 'member');
  actors.viewer = await newUser(t, 'viewer');

  const categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
  const project = await api(t, 'POST', '/projects', actors.admin.l, {
    name: uniqueName('権限表'),
    categoryId,
  });
  const projectId = project.body.id as string;
  const process = await api(t, 'POST', `/projects/${projectId}/processes`, actors.admin.l, {
    name: '工程',
  });
  const status = await t.owner.status.findFirstOrThrow({ where: { deletedAt: null } });
  const category = await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } });
  const notice = await api(t, 'POST', '/notices', actors.admin.l, {
    body: '権限表の試験',
    displayFrom: new Date(Date.now() - 3_600_000).toISOString(),
    displayUntil: new Date(Date.now() + 86_400_000).toISOString(),
  });
  restricted.mfa_verification_required = await login(
    t,
    await createUser(t, { role: 'admin', enrolled: true }),
  );
  restricted.mfa_enrollment_required = await login(t, await createUser(t, { role: 'admin' }));
  ids = {
    projectId,
    processId: process.body.id as string,
    statusId: status.id,
    categoryId: category.id,
    noticeId: notice.body.id as string,
  };
});
afterAll(async () => {
  // 自分が作ったお知らせだけを消す（他の試験の行に触れない。RV2-006）。
  await t.owner.notice.deleteMany({ where: { id: ids['noticeId'] as string } });
  await t.close();
});

/** `{id}` の意味は、パスの形から決める（/projects/{id}…＝プロジェクト、/processes/{id}＝工程など）。 */
function resolve(entry: PermissionEntry, existing: boolean): string {
  const target = (kind: string): string => (existing ? (ids[kind] as string) : NO_SUCH);
  let path = entry.path;
  const idKind = path.startsWith('/projects')
    ? 'projectId'
    : path.startsWith('/processes')
      ? 'processId'
      : path.startsWith('/settings/statuses')
        ? 'statusId'
        : path.startsWith('/settings/categories')
          ? 'categoryId'
          : 'noticeId';
  path = path.replace('{id}', target(idKind)).replace('{userId}', NO_SUCH);
  return path;
}

const bodyOf = (entry: PermissionEntry): unknown =>
  entry.method === 'GET' || entry.method === 'DELETE' ? undefined : {};

const ENTRIES: readonly PermissionEntry[] = PERMISSIONS;

const label = (e: PermissionEntry) => `#${e.id} ${e.method} ${e.path}`;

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
    const actor = actors[role];
    const run = (existing: boolean) =>
      api(t, entry.method, resolve(entry, existing), actor.l, bodyOf(entry));

    if (access === 'deny') {
      // 対象が存在してもしなくても、同じ 403（存在を探らせない）。
      for (const existing of [true, false]) {
        expectProblem(await run(existing), 403, 'FORBIDDEN');
      }
      return;
    }
    if (access === 'allow') {
      const r = await run(true);
      expect(r.status, `${label(entry)} ${role}: ${JSON.stringify(r.body)}`).not.toBe(403);
      expect(r.status).not.toBe(401);
      if (entry.method === 'GET') expect(r.status).toBe(200);
      return;
    }
    // member（○(M)）：一覧（パスに {id} がない）は自分の範囲を 200 で返す。個別はメンバーでなければ 404。
    if (!entry.path.includes('{id}')) {
      expect((await run(true)).status).toBe(200);
      return;
    }
    expectProblem(await run(true), 404, 'NOT_FOUND'); // メンバーではない
    expectProblem(await run(false), 404, 'NOT_FOUND'); // 存在しない（上と区別できない）
    const added = await api(t, 'POST', `/projects/${ids['projectId']}/members`, actors.admin.l, {
      userId: actor.user.id,
    });
    expect([200, 201]).toContain(added.status);
    expect((await run(true)).status).toBe(200);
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

  it('未ログイン：公開は 200、ほかは 401 UNAUTHENTICATED', async () => {
    const r = await call(t, {
      method: entry.method,
      url: `/api/v1${resolve(entry, true)}`,
      ...(bodyOf(entry) === undefined ? {} : { body: bodyOf(entry) }),
    });
    if (entry.public === true) expect(r.status).toBe(200);
    else expectProblem(r, 401, 'UNAUTHENTICATED');
  });

  it('制限状態（初期パスワードのまま）：公開以外は 403 PASSWORD_CHANGE_REQUIRED', async () => {
    const u = await createUser(t, { role: 'member', mustChangePassword: true });
    const l = await login(t, u);
    const r = await api(t, entry.method, resolve(entry, true), l, bodyOf(entry));
    if (entry.public === true) expect(r.status).toBe(200);
    else expectProblem(r, 403, 'PASSWORD_CHANGE_REQUIRED');
  });

  // GET は CSRF の対象外（空の試験を出さない。RV2-005 (b)）。
  it.skipIf(entry.method === 'GET')(
    'CSRF トークンなしの変更は、権限の判定より前に 403 CSRF_TOKEN_INVALID（管理者でも）',
    async () => {
      const r = await call(t, {
        method: entry.method,
        url: `/api/v1${resolve(entry, true)}`,
        sid: actors.admin.l.sid,
        ...(bodyOf(entry) === undefined ? {} : { body: bodyOf(entry) }),
      });
      expectProblem(r, 403, 'CSRF_TOKEN_INVALID');
    },
  );

  // 管理者でも、第二要素の確認・登録の前は書き込みの権限を持たない（API 2.7。RV2-005 (a)）。
  it.each(['mfa_verification_required', 'mfa_enrollment_required'] as const)(
    '管理者の制限状態 %s：公開は 200、ほかは 403（状態別の code）',
    async (state) => {
      const r = await api(t, entry.method, resolve(entry, true), restricted[state], bodyOf(entry));
      if (entry.public === true) expect(r.status).toBe(200);
      else {
        expectProblem(
          r,
          403,
          state === 'mfa_verification_required'
            ? 'MFA_VERIFICATION_REQUIRED'
            : 'MFA_ENROLLMENT_REQUIRED',
        );
      }
    },
  );
});

describe('SEC-072：登録した全ルートの宣言は、権限表（policyFor）か許可一覧から来ている', () => {
  it('/api/v1 の全ルート ＝ 権限表の全行 ＋ 許可一覧（インクリメント1の分）。重複も漏れもない', () => {
    const routes = declaredV1Routes();
    const fromTable = [...routes].filter(([, v]) => v.fromTable).map(([k]) => k);
    const legacy = [...routes].filter(([, v]) => !v.fromTable).map(([k]) => k);

    // 表から作ったルート：表の行と1対1
    const tableKeys = PERMISSIONS.map(
      (e) => `${e.method} /api/v1${e.path.replace(/\{(\w+)\}/g, ':$1')}`,
    );
    expect(fromTable.sort()).toEqual([...tableKeys].sort());
    // 表を通さないルート：許可一覧のとおり（古い項目が残っていない。新しいルートが紛れ込んでいない）
    expect(legacy.sort()).toEqual([...LEGACY_ROUTE_POLICIES].sort());
  });
});
