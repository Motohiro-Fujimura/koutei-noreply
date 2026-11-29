/**
 * 制御文字（とくに NUL・U+0000）を含む入力で 5xx にならないことの結合試験（BUG-011）。
 * PostgreSQL の text・jsonb は NUL を扱えず（22021・22P05）、検査を通って DB に届くと 500 になる。
 * ログイン（#1）の loginId がその抜けだった（auth-login.db.test.ts に個別の試験）。ここでは、ほかの入口
 * （パスワード・TOTP・登録コード・利用者・お知らせ・CSV の取り込み・クエリ・パス）を横断して確かめる。
 * 実行：pnpm --filter @app/api test:db
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  call,
  createTestApp,
  createUser,
  login,
  uniqueSuffix,
  type Reply,
  type TestApp,
} from '../test-support/db-app.js';
import {
  api,
  expectProblem,
  newAdmin,
  uniqueName,
  uploadCsv,
  type Actor,
} from '../test-support/api.js';

const NUL = '\u0000';
let t: TestApp;
let admin: Actor;
const importIds: string[] = [];

beforeAll(async () => {
  t = await createTestApp({ pwned: () => Promise.resolve(false) });
  admin = await newAdmin(t);
});
afterAll(async () => {
  for (const id of importIds) await t.owner.csvImport.deleteMany({ where: { id } });
  // 後始末の確認（BUG-012）：この試験の管理者のお知らせを残さない（#8 は全件を返すため、他のファイルの件数の検査を壊す）。
  const leftNotices = await t.owner.notice.count({ where: { createdById: admin.user.id } });
  await t.close();
  expect(leftNotices, 'この試験が作ったお知らせが残っている').toBe(0);
});

/** 5xx でない（理由が分かるよう本文を添える）。 */
function expectNot5xx(r: Reply, label: string) {
  expect(r.status, `${label}: ${JSON.stringify(r.body)}`).toBeLessThan(500);
}

describe('未ログイン・認証の入口（#1・#4〜#7・#64）', () => {
  it('#1 ログイン：loginId の NUL は 400、password の NUL は 401（照合に回す）', async () => {
    const u = await createUser(t);
    const id = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { loginId: `x${NUL}`, password: 'x' },
    });
    expectProblem(id, 400, 'VALIDATION_FAILED');
    const pw = await call(t, {
      method: 'POST',
      url: '/api/v1/auth/login',
      body: { loginId: u.loginId, password: `pw${NUL}` },
    });
    expectProblem(pw, 401, 'LOGIN_FAILED');
  });

  it('#4 パスワード変更：現在・新しいパスワードの NUL で 5xx にならない（DB にはハッシュだけを保存する）', async () => {
    const u = await createUser(t);
    const l = await login(t, u);
    const wrong = await api(t, 'POST', '/auth/password', l, {
      currentPassword: `wrong${NUL}`,
      newPassword: 'Another-Passw0rd-1',
    });
    expectProblem(wrong, 400, 'CURRENT_PASSWORD_INCORRECT');
    const changed = await api(t, 'POST', '/auth/password', l, {
      currentPassword: u.password,
      newPassword: `New${NUL}Passw0rd-2026`,
    });
    expectNot5xx(changed, '新しいパスワードに NUL');
    expect(changed.status).toBe(200); // パスワードの文字は制限しない（現行の規則。DB にはハッシュだけ）
  });

  it('#5・#64 TOTP のコード・#6 登録コードの NUL は 400 VALIDATION_FAILED か 4xx（5xx にしない）', async () => {
    const verifyUser = await createUser(t, { role: 'admin', enrolled: true });
    const l = await login(t, verifyUser);
    expectProblem(
      await api(t, 'POST', '/auth/mfa/verify', l, { code: `12345${NUL}` }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api(t, 'POST', '/auth/reauth', admin.l, { code: `${NUL}23456` }),
      400,
      'VALIDATION_FAILED',
    );
    const enrollUser = await createUser(t, {
      role: 'admin',
      enrollCode: { code: 'ABCD2345EFGH6789' },
    });
    const le = await login(t, enrollUser);
    const enroll = await api(t, 'POST', '/auth/mfa/enroll', le, {
      enrollmentCode: `ABCD${NUL}2345EFGH6789`,
    });
    expectNot5xx(enroll, '登録コードに NUL');
    expectProblem(enroll, 401, 'MFA_ENROLLMENT_CODE_INVALID'); // 照合はメモリ上（DB に渡さない）
  });
});

describe('ログイン後の本文（利用者・プロジェクト・お知らせ）', () => {
  it('#10 POST /users：loginId・表示名の NUL は 400、初期パスワードの NUL も 5xx にならない', async () => {
    const base = { role: 'member', initialPassword: 'Initial-Passw0rd-1' };
    const id = await api(t, 'POST', '/users', admin.l, {
      ...base,
      loginId: `u${NUL}x`,
      displayName: uniqueName('名'),
    });
    expectProblem(id, 400, 'VALIDATION_FAILED');
    const name = await api(t, 'POST', '/users', admin.l, {
      ...base,
      loginId: `nul-${uniqueSuffix()}`,
      displayName: `名${NUL}前`,
    });
    expectProblem(name, 400, 'VALIDATION_FAILED');
    const pw = await api(t, 'POST', '/users', admin.l, {
      role: 'member',
      loginId: `nulpw-${uniqueSuffix()}`,
      displayName: uniqueName('名'),
      initialPassword: `Initial${NUL}Passw0rd-1`,
    });
    expectNot5xx(pw, '初期パスワードに NUL');
    expect(pw.status).toBe(201);
  });

  it('プロジェクト名・お知らせの本文・未知のキーの NUL は 400', async () => {
    expectProblem(
      await api(t, 'POST', '/projects', admin.l, { name: `P${NUL}` }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api(t, 'POST', '/notices', admin.l, {
        body: `本文${NUL}`,
        startsAt: null,
        endsAt: null,
      }),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await api(t, 'POST', '/projects', admin.l, { name: uniqueName('P'), [`k${NUL}`]: 1 }),
      400,
      'VALIDATION_FAILED',
    );
  });
});

describe('クエリ・パスの NUL（%00）', () => {
  const queries = [
    '/tasks?sort=name%00:asc',
    '/tasks?projectId=%00',
    '/tasks?due=%00',
    '/tasks?plannedEndFrom=2026-01-01%00',
    '/tasks?limit=1%00',
    '/tasks?%00=1',
    '/views/kanban?plannedAssigneeId=%00',
    '/views/gantt?projectId=%00',
    '/tasks/export?sort=%00',
    '/sync?cursor=%00',
    '/notices?limit=%00',
    '/projects?includeArchived=%00',
  ];
  it.each(queries)('GET %s は 400 VALIDATION_FAILED', async (path) => {
    const r = await api(t, 'GET', path, admin.l);
    expectNot5xx(r, path);
    expectProblem(r, 400, 'VALIDATION_FAILED');
  });

  const paths = [
    '/projects/%00',
    '/tasks/%00',
    '/users/%00',
    '/csv-imports/%00',
    '/tasks/%00/history',
  ];
  it.each(paths)('GET %s は 404', async (path) => {
    expectProblem(await api(t, 'GET', path, admin.l), 404, 'NOT_FOUND');
  });
});

describe('CSV の取り込み（#59・#61）', () => {
  const header = '"No.","案件区分","案件名","タスク","予定担当者"\r\n';

  it('NUL を含むファイルは 400 CSV_VALIDATION_FAILED（読めないファイル）', async () => {
    const r = await uploadCsv(
      t,
      admin.l,
      Buffer.from(`${header}"1","区分","案件${NUL}","タスク",""\r\n`),
    );
    expectNot5xx(r, 'NUL を含む CSV');
    expectProblem(r, 400, 'CSV_VALIDATION_FAILED');
  });

  it('ファイル名の NUL は除いて保存する（5xx にしない）', async () => {
    const r = await uploadCsv(
      t,
      admin.l,
      Buffer.from(`${header}"1","区分","案件","タスク",""\r\n`),
      {
        fileName: `a${NUL}b.csv`,
      },
    );
    expectNot5xx(r, 'ファイル名に NUL');
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    importIds.push(r.body.id as string);
    expect(r.body.fileName).toBe('ab.csv');
  });

  it('担当者の対応づけの sourceName の NUL は 400（未知の名前）', async () => {
    const cat = await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } });
    const r = await uploadCsv(
      t,
      admin.l,
      Buffer.from(`${header}"1","${cat.name}","${uniqueName('取込')}","タスク","知らない人"\r\n`),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    importIds.push(r.body.id as string);
    const put = await api(
      t,
      'PUT',
      `/csv-imports/${r.body.id as string}/assignee-mapping`,
      admin.l,
      {
        version: r.body.version as number,
        mappings: [{ sourceName: `知らない人${NUL}`, userId: null }],
      },
    );
    expectProblem(put, 400, 'VALIDATION_FAILED');
  });
});

// ---- SEC-209：本文を受ける変更系の入口を横断する（文字列の項目すべてに NUL を入れ、5xx にしない） ----

const HOUR = 3_600_000;
const noticeTimes = () => ({
  displayFrom: new Date(Date.now() - HOUR).toISOString(),
  displayUntil: new Date(Date.now() + 24 * HOUR).toISOString(),
});

/** 本文の各項目に NUL を入れた要求を順に送り、すべて 5xx でなく 400 VALIDATION_FAILED になることを確かめる。 */
async function expectAllBad(
  label: string,
  send: (body: Record<string, unknown>) => Promise<Reply>,
  base: Record<string, unknown>,
  fields: readonly string[],
) {
  for (const f of fields) {
    const v = base[f];
    const bad = typeof v === 'string' ? `${v}${NUL}` : `${NUL}`;
    const r = await send({ ...base, [f]: bad });
    expectNot5xx(r, `${label} ${f}`);
    expectProblem(r, 400, 'VALIDATION_FAILED');
  }
}

describe('SEC-209 変更系の入口（PATCH・POST・PUT）への NUL', () => {
  let categoryId: string;
  let statusId: string;
  let projectId: string;
  let projectVersion: number;
  let proc: { id: string; version: number };
  let task: { id: string; version: number };
  let notice: { id: string; version: number };
  let targetUser: { id: string; version: number };
  let newStatus: { id: string; version: number };
  let newCategory: { id: string; version: number };
  const uuid = '00000000-0000-4000-8000-000000000001';

  beforeAll(async () => {
    categoryId = (await t.owner.category.findFirstOrThrow({ where: { deletedAt: null } })).id;
    statusId = (await t.owner.status.findFirstOrThrow({ where: { deletedAt: null } })).id;
    const p = await api(t, 'POST', '/projects', admin.l, { name: uniqueName('NUL'), categoryId });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    projectId = p.body.id as string;
    projectVersion = p.body.version as number;
    const pr = await api(t, 'POST', `/projects/${projectId}/processes`, admin.l, {
      name: uniqueName('工程'),
    });
    expect(pr.status).toBe(201);
    proc = { id: pr.body.id as string, version: pr.body.version as number };
    const tk = await api(t, 'POST', '/tasks', admin.l, { projectId, name: uniqueName('T') });
    expect(tk.status, JSON.stringify(tk.body)).toBe(201);
    task = { id: tk.body.id as string, version: tk.body.version as number };
    const n = await api(t, 'POST', '/notices', admin.l, { body: 'お知らせ', ...noticeTimes() });
    expect(n.status, JSON.stringify(n.body)).toBe(201);
    const nb = n.body.notice as { id: string; version: number };
    notice = { id: nb.id, version: nb.version };
    const u = await api(t, 'POST', '/users', admin.l, {
      role: 'member',
      loginId: `nult-${uniqueSuffix()}`,
      displayName: uniqueName('対象'),
      initialPassword: 'Initial-Passw0rd-1',
    });
    expect(u.status, JSON.stringify(u.body)).toBe(201);
    targetUser = { id: u.body.id as string, version: u.body.version as number };
    const s = await api(t, 'POST', '/settings/statuses', admin.l, { name: uniqueName('状') });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    newStatus = { id: s.body.id as string, version: s.body.version as number };
    const c = await api(t, 'POST', '/settings/categories', admin.l, { name: uniqueName('区') });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    newCategory = { id: c.body.id as string, version: c.body.version as number };
  });
  afterAll(async () => {
    await t.owner.task.deleteMany({ where: { projectId } });
    // 表示中のお知らせ（24 時間）は #8 に全件出るため、残すと notices.db.test.ts などの件数の検査を壊す（BUG-012）。
    if (notice) await t.owner.notice.deleteMany({ where: { id: notice.id } });
    // 有効な状態・区分を残すと、かんばんの列・設定の一覧に出る。試験で作った分だけ論理削除する（BUG-012）。
    const now = new Date();
    if (newStatus) {
      await t.owner.status.updateMany({ where: { id: newStatus.id }, data: { deletedAt: now } });
    }
    if (newCategory) {
      await t.owner.category.updateMany({
        where: { id: newCategory.id },
        data: { deletedAt: now },
      });
    }
  });

  it('PATCH /users/:id（displayName・role）', async () => {
    await expectAllBad(
      'PATCH /users',
      (b) => api(t, 'PATCH', `/users/${targetUser.id}`, admin.l, b),
      { version: targetUser.version, displayName: '名', role: 'member' },
      ['displayName', 'role'],
    );
  });

  it('POST /users/:id/password-reset（initialPassword は秘密の項目：5xx にしない）', async () => {
    const r = await api(t, 'POST', `/users/${targetUser.id}/password-reset`, admin.l, {
      version: targetUser.version,
      initialPassword: `Reset${NUL}Passw0rd-2026`,
    });
    expectNot5xx(r, 'password-reset の NUL');
  });

  it('PATCH /tasks/:id（name・memo・日付・各 ID）', async () => {
    await expectAllBad(
      'PATCH /tasks',
      (b) => api(t, 'PATCH', `/tasks/${task.id}`, admin.l, b),
      {
        version: task.version,
        name: 'T',
        memo: 'm',
        statusId,
        processId: proc.id,
        plannedStartDate: '2026-01-01',
        plannedEndDate: '2026-01-02',
        plannedAssigneeId: admin.user.id,
        actualAssigneeId: admin.user.id,
        actualStartAt: '2026-01-01T09:00:00+09:00',
        actualEndAt: '2026-01-01T10:00:00+09:00',
      },
      [
        'name',
        'memo',
        'statusId',
        'processId',
        'plannedStartDate',
        'plannedEndDate',
        'plannedAssigneeId',
        'actualAssigneeId',
        'actualStartAt',
        'actualEndAt',
      ],
    );
  });

  it('POST /tasks（name・memo・各 ID・日付）', async () => {
    await expectAllBad(
      'POST /tasks',
      (b) => api(t, 'POST', '/tasks', admin.l, b),
      {
        projectId,
        name: 'T',
        memo: 'm',
        statusId,
        processId: proc.id,
        plannedStartDate: '2026-01-01',
        plannedAssigneeId: admin.user.id,
        actualStartAt: '2026-01-01T09:00:00+09:00',
      },
      [
        'projectId',
        'name',
        'memo',
        'statusId',
        'processId',
        'plannedStartDate',
        'plannedAssigneeId',
        'actualStartAt',
      ],
    );
  });

  it('POST /tasks/:id/move（statusId・beforeTaskId・afterTaskId）', async () => {
    await expectAllBad(
      'move',
      (b) => api(t, 'POST', `/tasks/${task.id}/move`, admin.l, b),
      { version: task.version, statusId, beforeTaskId: uuid, afterTaskId: uuid },
      ['statusId', 'beforeTaskId', 'afterTaskId'],
    );
  });

  it('PATCH /projects/:id（name・description・categoryId・日付）', async () => {
    await expectAllBad(
      'PATCH /projects',
      (b) => api(t, 'PATCH', `/projects/${projectId}`, admin.l, b),
      {
        version: projectVersion,
        name: 'P',
        description: 'd',
        categoryId,
        startDate: '2026-01-01',
        endDate: '2026-01-02',
      },
      ['name', 'description', 'categoryId', 'startDate', 'endDate'],
    );
  });

  it('POST /projects/:id/processes・PATCH /processes/:id（name）', async () => {
    await expectAllBad(
      'POST processes',
      (b) => api(t, 'POST', `/projects/${projectId}/processes`, admin.l, b),
      { name: '工程' },
      ['name'],
    );
    await expectAllBad(
      'PATCH processes',
      (b) => api(t, 'PATCH', `/processes/${proc.id}`, admin.l, b),
      { version: proc.version, name: '工程' },
      ['name'],
    );
  });

  it('POST /projects/:id/members（userId）', async () => {
    await expectAllBad(
      'members',
      (b) => api(t, 'POST', `/projects/${projectId}/members`, admin.l, b),
      { userId: targetUser.id },
      ['userId'],
    );
  });

  it('PATCH /notices/:id（body・日時・停止予定）', async () => {
    await expectAllBad(
      'PATCH /notices',
      (b) => api(t, 'PATCH', `/notices/${notice.id}`, admin.l, b),
      {
        version: notice.version,
        body: '本文',
        ...noticeTimes(),
        maintenanceStart: noticeTimes().displayFrom,
        maintenanceEnd: noticeTimes().displayUntil,
      },
      ['body', 'displayFrom', 'displayUntil', 'maintenanceStart', 'maintenanceEnd'],
    );
  });

  it('設定の状態：POST・PATCH・PUT（順序・一括保存）', async () => {
    await expectAllBad(
      'POST status',
      (b) => api(t, 'POST', '/settings/statuses', admin.l, b),
      { name: '状', isDone: false },
      ['name'],
    );
    await expectAllBad(
      'PATCH status',
      (b) => api(t, 'PATCH', `/settings/statuses/${newStatus.id}`, admin.l, b),
      { version: newStatus.version, name: '状' },
      ['name'],
    );
    const order = await api(t, 'PUT', '/settings/statuses/order', admin.l, {
      items: [{ id: `${newStatus.id}${NUL}`, version: newStatus.version }],
    });
    expectNot5xx(order, 'PUT statuses/order');
    expectProblem(order, 400, 'VALIDATION_FAILED');
    const bulkRow = { id: newStatus.id, version: newStatus.version, name: '状', isDone: false };
    for (const row of [
      { ...bulkRow, name: `状${NUL}` },
      { ...bulkRow, id: `${newStatus.id}${NUL}` },
      { name: `新${NUL}`, isDone: false },
    ]) {
      const r = await api(t, 'PUT', '/settings/statuses', admin.l, { baseCursor: 0, items: [row] });
      expectNot5xx(r, 'PUT statuses 一括');
      expectProblem(r, 400, 'VALIDATION_FAILED');
    }
  });

  it('設定の分類：POST・PATCH・PUT（順序・一括保存）', async () => {
    await expectAllBad(
      'POST category',
      (b) => api(t, 'POST', '/settings/categories', admin.l, b),
      { name: '区' },
      ['name'],
    );
    await expectAllBad(
      'PATCH category',
      (b) => api(t, 'PATCH', `/settings/categories/${newCategory.id}`, admin.l, b),
      { version: newCategory.version, name: '区' },
      ['name'],
    );
    const order = await api(t, 'PUT', '/settings/categories/order', admin.l, {
      items: [{ id: `${newCategory.id}${NUL}`, version: newCategory.version }],
    });
    expectNot5xx(order, 'PUT categories/order');
    expectProblem(order, 400, 'VALIDATION_FAILED');
    const bulkRow = { id: newCategory.id, version: newCategory.version, name: '区' };
    for (const row of [
      { ...bulkRow, name: `区${NUL}` },
      { ...bulkRow, id: `${newCategory.id}${NUL}` },
      { name: `新${NUL}` },
    ]) {
      const r = await api(t, 'PUT', '/settings/categories', admin.l, {
        baseCursor: 0,
        items: [row],
      });
      expectNot5xx(r, 'PUT categories 一括');
      expectProblem(r, 400, 'VALIDATION_FAILED');
    }
  });

  it('パスの id の NUL（%00）は 5xx にならない', async () => {
    const cases: [Parameters<typeof api>[1], string, unknown][] = [
      ['PATCH', '/users/%00', { version: 1, displayName: 'x' }],
      ['PATCH', '/tasks/%00', { version: 1, name: 'x' }],
      ['POST', '/tasks/%00/move', { version: 1, statusId }],
      ['PATCH', '/projects/%00', { version: 1, name: 'x' }],
      ['POST', '/projects/%00/processes', { name: 'x' }],
      ['POST', '/projects/%00/members', { userId: admin.user.id }],
      ['PATCH', '/processes/%00', { version: 1, name: 'x' }],
      ['PATCH', '/notices/%00', { version: 1, body: 'x' }],
      ['PATCH', '/settings/statuses/%00', { version: 1, name: 'x' }],
      ['PATCH', '/settings/categories/%00', { version: 1, name: 'x' }],
      ['POST', '/users/%00/password-reset', { version: 1, initialPassword: 'Initial-Passw0rd-1' }],
    ];
    for (const [m, path, body] of cases) {
      expectNot5xx(await api(t, m, path, admin.l, body), `${m} ${path}`);
    }
  });
});
