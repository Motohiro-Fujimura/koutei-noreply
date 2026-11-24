/**
 * 負荷用 DB（koutei_perf）への大量データの投入（NFR-004 の前提規模。テスト計画書 5.2・10.2）。
 *
 *   pnpm perf:seed                 既定の規模で投入（既存のデータは消して入れ直す）
 *   pnpm perf:seed --small         動作確認用の 1/20 の規模（タスク 1,000・履歴 25,000）
 *   pnpm perf:seed --seed=42       乱数の種（既定 20260101）。同じ種・同じ基準日なら同じデータ（ID・値）になる
 *   pnpm perf:seed --base-date=2026-11-24   日付の基準日（既定は今日。JST）
 *
 * 規模（要件定義書 NFR-004・詳細設計_データ 10章の前提規模）：
 *   利用者 50（管理者 1・担当者 39・閲覧者 10）／プロジェクト 200／タスク 20,000／変更履歴 500,000
 *   プロジェクトの内訳（1 プロジェクト 1,000 件以下）：
 *     PERF-001 = 1,000 件（一覧の計測用）／PERF-002 = 500 件（かんばん）／PERF-003 = 300 件（ガント）
 *     PERF-004〜008 = 各 1,000 件（合計 5,000 件。CSV 出力 5,000 行の計測用）
 *     PERF-009〜200 = 残り 13,200 件を 68〜69 件ずつ
 *
 * 安全：接続先は koutei_perf だけ（assertPerfDatabase と、サーバーが答える current_database() の二重確認）。
 * 開発 DB・E2E 用 DB・stg・本番には接続しない。
 * 実行は apps/api から（tsx・pg・Prisma の依存を使うため）。pnpm perf:seed がそうしている。
 * 変更履歴の occurred_at は INSERT 時にトリガーが now() に固定する（SEC-012）ので、投入の間だけトリガーを無効にして
 * 直近 180 日に分布させて入れ、終わったら必ず有効に戻す（koutei_perf のみ）。
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { asBytes, encryptTotpSecret } from '../../apps/api/src/auth/crypto.js';
import { createPasswordHasher } from '../../apps/api/src/auth/password-hasher.js';
import { API_DIR } from '../e2e/support/env.js';
import {
  ENV_FILE,
  STATE_FILE,
  assertPerfDatabase,
  createRng,
  createUuidFactory,
  perfDatabaseUrls,
  type PerfState,
} from './support.js';

const args = process.argv.slice(2);
const argOf = (name: string): string | undefined =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const small = args.includes('--small');
const SEED = Number(argOf('seed') ?? 20260101);
const jstToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
const BASE_DATE = argOf('base-date') ?? jstToday;
if (!/^\d{4}-\d{2}-\d{2}$/.test(BASE_DATE)) throw new Error('--base-date は YYYY-MM-DD で指定');

const SCALE = small ? 20 : 1;
const N_MEMBERS = 39;
const N_VIEWERS = 10;
const N_PROJECTS = 200;
const HISTORY_TOTAL = 500_000 / SCALE;
/** PERF-001〜008 の件数（一覧・かんばん・ガント・CSV 5,000 行用）。 */
const BIG_PROJECTS = [1000, 500, 300, 1000, 1000, 1000, 1000, 1000].map((n) =>
  Math.ceil(n / SCALE),
);
const N_TASKS_TOTAL = 20_000 / SCALE;
const BATCH = 5_000;

const log = (s: string): void => {
  process.stdout.write(`${s}\n`);
};

const addDays = (base: string, days: number): string => {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

interface TaskRow {
  id: string;
  project: string;
  process: string | null;
  name: string;
  status: number; // statusIds の添字
  start: string | null;
  end: string | null;
  hours: string | null;
  actualHours: string | null;
  plannedAssignee: string | null;
  actualAssignee: string | null;
  progress: number;
  memo: string | null;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
}

interface HistoryRow {
  batch: string;
  entity: string;
  project: string;
  op: string;
  field: string | null;
  oldV: string | null;
  newV: string | null;
  actor: string;
  at: Date;
}

/** pg の Client のうち使う部分だけ（pg の型は apps/api の依存で、ここからは見えない）。 */
interface PgClient {
  connect(): Promise<void>;
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
  end(): Promise<void>;
}

async function main(): Promise<void> {
  const { ownerUrl } = perfDatabaseUrls();
  assertPerfDatabase(ownerUrl);
  const requireFromApi = createRequire(resolve(API_DIR, 'package.json'));
  const { Client } = requireFromApi('pg') as {
    Client: new (c: { connectionString: string }) => PgClient;
  };
  const db = new Client({ connectionString: ownerUrl });
  await db.connect();
  // 接続先の最終確認（接続文字列ではなく、サーバーが答える DB 名）
  const who = await db.query<{ db: string }>('select current_database() as db');
  if (who.rows[0]?.db !== 'koutei_perf') throw new Error('接続先が koutei_perf ではありません');

  const rng = createRng(SEED);
  const uuid = createUuidFactory(SEED + 1);

  // ---- 認証用の鍵（perf 専用。E2E の鍵は使わない） ----
  const key = (): string => randomBytes(32).toString('base64');
  const totpKeyB64 = key();
  mkdirSync(dirname(ENV_FILE), { recursive: true });
  writeFileSync(
    ENV_FILE,
    [
      '# 負荷試験専用の認証用の鍵（pnpm perf:seed が乱数で作る。git 管理外。本物の鍵ではない）',
      `LOGIN_KEY_HMAC_KEY=${key()}`,
      `ENROLL_CODE_HMAC_KEY=${key()}`,
      `TOTP_ENCRYPTION_KEYS=1:${totpKeyB64}`,
      'TOTP_ENCRYPTION_KEY_ID=1',
      'PWNED_PASSWORDS_ENABLED=false',
      '',
    ].join('\n'),
    { encoding: 'utf8', mode: 0o600 },
  );

  // ---- 既存のデータを消す（初期データの statuses・categories・settings は残す） ----
  log('1/6 既存データを削除');
  for (const t of [
    'csv_import_rows',
    'csv_imports',
    'change_histories',
    'audit_logs',
    'sessions',
    'login_throttles',
    'tasks',
    'processes',
    'project_members',
    'projects',
    'notices',
  ]) {
    await db.query(`DELETE FROM ${t}`);
  }
  await db.query('UPDATE statuses SET updated_by = NULL');
  await db.query('UPDATE categories SET updated_by = NULL');
  await db.query('UPDATE settings SET updated_by = NULL');
  await db.query('DELETE FROM users');

  // ---- 利用者 ----
  log('2/6 利用者');
  const password = `Perf-${randomBytes(12).toString('hex')}-Zk7`;
  const passwordHash = await createPasswordHasher().hash(password); // 全員同じパスワード（負荷用の試験データ）
  const adminId = uuid();
  const adminSecret = randomBytes(20);
  const ring = { keys: new Map([[1, Buffer.from(totpKeyB64, 'base64')]]), currentKeyId: 1 };
  const memberIds: string[] = [];
  const viewerIds: string[] = [];
  const memberLogins: string[] = [];
  const viewerLogins: string[] = [];
  const insertUser = async (
    id: string,
    loginId: string,
    displayName: string,
    role: 'admin' | 'member' | 'viewer',
    totp: Buffer | null,
  ): Promise<void> => {
    await db.query(
      `INSERT INTO users (id, login_id, display_name, role, password_hash, must_change_password,
                          password_changed_at, totp_secret_enc, totp_enrolled_at)
       VALUES ($1,$2,$3,$4::user_role,$5,false,now(),$6,$7)`,
      [
        id,
        loginId,
        displayName,
        role,
        passwordHash,
        totp === null ? null : asBytes(encryptTotpSecret(totp, id, ring)),
        totp === null ? null : new Date(),
      ],
    );
  };
  await insertUser(adminId, 'perf-admin', '性能管理者', 'admin', adminSecret);
  for (let i = 1; i <= N_MEMBERS; i++) {
    const id = uuid();
    const loginId = `perf-m${String(i).padStart(2, '0')}`;
    memberIds.push(id);
    memberLogins.push(loginId);
    await insertUser(id, loginId, `性能担当者${i}`, 'member', null);
  }
  for (let i = 1; i <= N_VIEWERS; i++) {
    const id = uuid();
    const loginId = `perf-v${String(i).padStart(2, '0')}`;
    viewerIds.push(id);
    viewerLogins.push(loginId);
    await insertUser(id, loginId, `性能閲覧者${i}`, 'viewer', null);
  }

  // ---- プロジェクト・メンバー・工程 ----
  log('3/6 プロジェクト・メンバー・工程');
  const cat = await db.query<{ id: string }>(
    'SELECT id FROM categories WHERE deleted_at IS NULL ORDER BY sort_order',
  );
  const categoryIds = cat.rows.map((r) => r.id);
  const sizes: number[] = [...BIG_PROJECTS];
  const restTotal = N_TASKS_TOTAL - sizes.reduce((a, b) => a + b, 0);
  const restCount = N_PROJECTS - sizes.length;
  const baseSize = Math.floor(restTotal / restCount);
  const extra = restTotal - baseSize * restCount;
  for (let i = 0; i < restCount; i++) sizes.push(baseSize + (i < extra ? 1 : 0));

  const projects = sizes.map((tasks, index) => ({
    id: uuid(),
    name: `PERF-${String(index + 1).padStart(3, '0')}`,
    tasks,
    index,
  }));
  for (const p of projects) {
    await db.query(
      `INSERT INTO projects (id, name, category_id, description, start_date, end_date, updated_by)
       VALUES ($1,$2,$3,$4,$5::date,$6::date,$7)`,
      [
        p.id,
        p.name,
        rng.pick(categoryIds),
        `負荷試験用のプロジェクト ${p.name}`,
        addDays(BASE_DATE, -90),
        addDays(BASE_DATE, 90),
        adminId,
      ],
    );
  }
  // メンバー：PERF-001〜008 は全員。残りは担当者・閲覧者ごとに 10 プロジェクト（種から決定）
  const memberships = new Set<string>();
  const addMember = (projectId: string, userId: string): void => {
    memberships.add(`${projectId}|${userId}`);
  };
  for (const p of projects.slice(0, 8)) {
    for (const u of [...memberIds, ...viewerIds]) addMember(p.id, u);
  }
  const smallProjects = projects.slice(8);
  for (const u of [...memberIds, ...viewerIds]) {
    for (let k = 0; k < 10; k++) addMember(rng.pick(smallProjects).id, u);
  }
  const memberPairs = [...memberships].map((m) => m.split('|') as [string, string]);
  // どのプロジェクトにも担当者が 1 人はいるようにする
  for (const p of smallProjects) {
    if (!memberPairs.some((m) => m[0] === p.id && memberIds.includes(m[1]))) {
      memberPairs.push([p.id, rng.pick(memberIds)]);
    }
  }
  await db.query(
    `INSERT INTO project_members (project_id, user_id, added_by)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[])`,
    [memberPairs.map((m) => m[0]), memberPairs.map((m) => m[1]), memberPairs.map(() => adminId)],
  );
  // 工程：大きいプロジェクトは 5 つ、他は 3 つ
  const processIdsByProject = new Map<string, string[]>();
  const pr: { id: string; project: string; name: string; order: number }[] = [];
  for (const p of projects) {
    const n = p.index < 8 ? 5 : 3;
    const ids: string[] = [];
    for (let k = 1; k <= n; k++) {
      const id = uuid();
      ids.push(id);
      pr.push({ id, project: p.id, name: `工程${k}`, order: k });
    }
    processIdsByProject.set(p.id, ids);
  }
  await db.query(
    `INSERT INTO processes (id, project_id, name, sort_order, updated_by)
     SELECT t.*, $5::uuid FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::int[]) AS t`,
    [
      pr.map((x) => x.id),
      pr.map((x) => x.project),
      pr.map((x) => x.name),
      pr.map((x) => x.order),
      adminId,
    ],
  );

  // ---- タスク ----
  log('4/6 タスク');
  const st = await db.query<{ id: string }>(
    'SELECT id FROM statuses WHERE deleted_at IS NULL ORDER BY sort_order',
  );
  const statusIds = st.rows.map((r) => r.id);
  if (statusIds.length !== 5)
    throw new Error('状態が 5 つではありません（初期データを確認してください）');
  const statusWeights = [30, 20, 10, 10, 30]; // 未対応・対応中・対応済み・確認済み・完了
  const fractional = requireFromApi('fractional-indexing') as {
    generateNKeysBetween: (a: string | null, b: string | null, n: number) => string[];
  };
  const now = new Date();
  const tasks: TaskRow[] = [];
  let taskNo = 0;
  for (const p of projects) {
    const procs = processIdsByProject.get(p.id) ?? [];
    const projectMembers = memberPairs
      .filter((m) => m[0] === p.id && memberIds.includes(m[1]))
      .map((m) => m[1]);
    const assignable = projectMembers.length > 0 ? projectMembers : memberIds;
    for (let k = 0; k < p.tasks; k++) {
      taskNo++;
      const status = rng.weighted([0, 1, 2, 3, 4], statusWeights);
      const hasDates = rng.next() < 0.95;
      const start = hasDates ? addDays(BASE_DATE, rng.int(-60, 60)) : null;
      const end = start === null ? null : addDays(start, rng.int(0, 30));
      const done = status === 4;
      const assignee = rng.next() < 0.9 ? rng.pick(assignable) : null;
      tasks.push({
        id: uuid(),
        project: p.id,
        process: rng.next() < 0.8 ? rng.pick(procs) : null,
        name: `性能試験タスク ${String(taskNo).padStart(6, '0')}`,
        status,
        start,
        end,
        hours: rng.next() < 0.8 ? (rng.int(1, 80) / 2).toFixed(2) : null,
        actualHours: done || status === 3 ? (rng.int(1, 80) / 2).toFixed(2) : null,
        plannedAssignee: assignee,
        actualAssignee: done ? assignee : null,
        progress: done ? 100 : status === 0 ? 0 : rng.int(10, 90),
        memo: rng.next() < 0.5 ? 'メモ。'.repeat(rng.int(1, 40)) : null,
        createdBy: rng.pick(assignable),
        updatedBy: rng.pick(assignable),
        createdAt: new Date(now.getTime() - rng.int(1, 180) * 86_400_000),
      });
    }
  }
  // 並びの鍵：状態ごとに全体で昇順（「すべて」のかんばんの列順）。登録順（seq）はこの配列の順
  const sortKeys: string[] = new Array<string>(tasks.length).fill('');
  for (let s = 0; s < statusIds.length; s++) {
    const idx = tasks.flatMap((t, i) => (t.status === s ? [i] : []));
    const keys = fractional.generateNKeysBetween(null, null, idx.length);
    idx.forEach((ti, j) => {
      sortKeys[ti] = keys[j] as string;
    });
  }
  for (let off = 0; off < tasks.length; off += BATCH) {
    const c = tasks.slice(off, off + BATCH);
    await db.query(
      `INSERT INTO tasks (id, project_id, process_id, name, status_id, planned_start_date, planned_end_date,
                          planned_hours, actual_hours, planned_assignee_id, actual_assignee_id, progress, memo,
                          sort_key, created_by, created_at, updated_by, updated_at)
       SELECT t.id, t.project_id, t.process_id, t.name, t.status_id, t.sd, t.ed, t.ph, t.ah, t.pa, t.aa,
              t.progress, t.memo, t.sort_key, t.created_by, t.created_at, t.updated_by, t.created_at
       FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::uuid[], $6::date[], $7::date[],
                   $8::numeric[], $9::numeric[], $10::uuid[], $11::uuid[], $12::smallint[], $13::text[],
                   $14::text[], $15::uuid[], $16::timestamptz[], $17::uuid[])
            WITH ORDINALITY AS t(id, project_id, process_id, name, status_id, sd, ed, ph, ah, pa, aa, progress,
                                 memo, sort_key, created_by, created_at, updated_by, n)
       ORDER BY t.n`,
      [
        c.map((t) => t.id),
        c.map((t) => t.project),
        c.map((t) => t.process),
        c.map((t) => t.name),
        c.map((t) => statusIds[t.status]),
        c.map((t) => t.start),
        c.map((t) => t.end),
        c.map((t) => t.hours),
        c.map((t) => t.actualHours),
        c.map((t) => t.plannedAssignee),
        c.map((t) => t.actualAssignee),
        c.map((t) => t.progress),
        c.map((t) => t.memo),
        c.map((_, i) => sortKeys[off + i]),
        c.map((t) => t.createdBy),
        c.map((t) => t.createdAt.toISOString()),
        c.map((t) => t.updatedBy),
      ],
    );
  }

  // ---- 変更履歴 ----
  log('5/6 変更履歴（トリガーを一時的に無効化して投入）');
  const fields: [string, (t: TaskRow) => [string, string]][] = [
    ['status', () => ['未対応', '対応中']],
    ['progress', () => [String(rng.int(0, 40)), String(rng.int(41, 100))]],
    ['plannedEndDate', (t) => [t.end ?? '', addDays(t.end ?? BASE_DATE, rng.int(1, 14))]],
    ['plannedAssignee', () => [uuid(), uuid()]],
    ['name', (t) => [t.name.replace('性能', '旧'), t.name]],
    ['memo', () => ['', 'メモを更新']],
    ['plannedHours', () => ['4.00', '8.00']],
  ];
  // 止める・投入・戻すを 1 つのトランザクションにする（途中で止まっても、トリガーが止まったまま残らない。SECT-001）
  await db.query('BEGIN');
  await db.query('ALTER TABLE change_histories DISABLE TRIGGER trg_change_histories_occurred_at');
  let inserted = 0;
  try {
    let buf: HistoryRow[] = [];
    const flush = async (): Promise<void> => {
      if (buf.length === 0) return;
      await db.query(
        `INSERT INTO change_histories (batch_id, entity_type, entity_id, project_id, operation, field_name,
                                       old_value, new_value, actor_id, occurred_at)
         SELECT t.b, 'task'::history_entity, t.e, t.p, t.o::history_op, t.f, t.ov, t.nv, t.a, t.at
         FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[],
                     $8::uuid[], $9::timestamptz[])
              WITH ORDINALITY AS t(b, e, p, o, f, ov, nv, a, at, n)
         ORDER BY t.n`,
        [
          buf.map((r) => r.batch),
          buf.map((r) => r.entity),
          buf.map((r) => r.project),
          buf.map((r) => r.op),
          buf.map((r) => r.field),
          buf.map((r) => r.oldV),
          buf.map((r) => r.newV),
          buf.map((r) => r.actor),
          buf.map((r) => r.at.toISOString()),
        ],
      );
      inserted += buf.length;
      buf = [];
    };
    // 発生順（id の昇順）に時刻が進むように、直近 180 日を等分し、タスクを巡回させて入れる
    // （BRIN 索引の相関が実運用に近くなる）。最初の 1 周は作成、以降は更新。
    const span = 180 * 86_400_000;
    const t0 = now.getTime() - span;
    for (let i = 0; i < HISTORY_TOTAL; i++) {
      const t = tasks[i % tasks.length] as TaskRow;
      const at = new Date(t0 + Math.floor((i / HISTORY_TOTAL) * span));
      if (i < tasks.length) {
        buf.push({
          batch: uuid(),
          entity: t.id,
          project: t.project,
          op: 'create',
          field: null,
          oldV: null,
          newV: t.name,
          actor: t.createdBy,
          at,
        });
      } else {
        const [field, make] = rng.pick(fields);
        const [oldV, newV] = make(t);
        buf.push({
          batch: uuid(),
          entity: t.id,
          project: t.project,
          op: 'update',
          field,
          oldV,
          newV,
          actor: t.updatedBy,
          at,
        });
      }
      if (buf.length >= BATCH) await flush();
    }
    await flush();
    await db.query('ALTER TABLE change_histories ENABLE TRIGGER trg_change_histories_occurred_at');
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK').catch(() => undefined);
    throw e;
  }

  // ---- 後片付け・件数確認 ----
  log('6/6 統計の更新と件数の確認');
  await db.query(
    'VACUUM (ANALYZE) tasks, change_histories, projects, project_members, processes, users',
  );
  const counts: Record<string, number> = {};
  for (const t of [
    'users',
    'projects',
    'project_members',
    'processes',
    'tasks',
    'change_histories',
  ]) {
    const r = await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`);
    counts[t] = Number(r.rows[0]?.n);
  }
  const trig = await db.query<{ tgenabled: string }>(
    `SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_change_histories_occurred_at'`,
  );
  if (trig.rows[0]?.tgenabled !== 'O') throw new Error('トリガーが有効に戻っていません');
  const perStatus = await db.query<{ name: string; n: string }>(
    `SELECT s.name, count(*) AS n FROM tasks t JOIN statuses s ON s.id = t.status_id
     GROUP BY s.name, s.sort_order ORDER BY s.sort_order`,
  );
  await db.end();

  const [list, kanban, gantt] = projects as [
    (typeof projects)[number],
    (typeof projects)[number],
    (typeof projects)[number],
  ];
  const state: PerfState = {
    createdAt: new Date().toISOString(),
    seed: SEED,
    counts,
    password,
    admin: { loginId: 'perf-admin', totpSecretHex: adminSecret.toString('hex') },
    members: memberLogins,
    viewers: viewerLogins,
    projects: {
      list: { id: list.id, name: list.name, tasks: list.tasks },
      kanban: { id: kanban.id, name: kanban.name, tasks: kanban.tasks },
      gantt: { id: gantt.id, name: gantt.name, tasks: gantt.tasks },
    },
    csv5000ProjectIds: projects.slice(3, 8).map((p) => p.id),
    statusIds,
  };
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });

  log(`完了（種 ${SEED}・基準日 ${BASE_DATE}${small ? '・--small' : ''}）`);
  log(
    `  利用者 ${counts['users']}／プロジェクト ${counts['projects']}／メンバー ${counts['project_members']}／工程 ${counts['processes']}`,
  );
  log(`  タスク ${counts['tasks']}／変更履歴 ${counts['change_histories']}（投入 ${inserted}）`);
  log(`  状態別：${perStatus.rows.map((r) => `${r.name} ${r.n}`).join('／')}`);
}

main().catch((err: unknown) => {
  process.stderr.write(
    `perf:seed に失敗しました：${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
