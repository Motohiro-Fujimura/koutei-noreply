/**
 * E2E 専用 DB（koutei_e2e）の初期データ（標準データ。テスト計画書 5.2）。
 *  - 状態 5段階・区分 3・期限間近日数は、マイグレーション 0005 で入っている。ここでは利用者・プロジェクト・工程・タスクを足す。
 *  - パスワードと TOTP の秘密は、実行のたびに乱数で作る（本物の秘密ではない）。tests/e2e/.state/accounts.json にだけ書く（git 管理外）。
 *  - 接続は app_owner（E2E 専用 DB のみ。assertE2eDatabase で確認）。製品の seed（prisma/seed/dev.ts）は使わない
 *    （接続先の許可リスト `_dev`・`_test` に合わないため。製品コードは変えない）。
 * 実行は setup.ts から呼ばれる。
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { asBytes, encryptTotpSecret } from '../../../apps/api/src/auth/crypto.js';
import {
  generateEnrollmentCode,
  hashEnrollmentCode,
} from '../../../apps/api/src/auth/enroll-code.js';
import { createPasswordHasher } from '../../../apps/api/src/auth/password-hasher.js';
import { jstDate } from '../support/time.js';
import { PrismaClient } from '../../../apps/api/src/generated/prisma/client.js';
import type { Account, AccountKey, ProjectRef, SeedState } from '../support/accounts.js';
import {
  API_DIR,
  STATE_FILE,
  assertE2eDatabase,
  e2eDatabaseUrls,
  e2eKeyEnv,
} from '../support/env.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** 12〜128 文字・英字と数字を含む（パスワード規則）。乱数で作る。 */
function randomPassword(): string {
  return `E2e-${randomBytes(12).toString('hex')}-Zk7`;
}

export { jstDate };

const toDate = (s: string | null): Date | null => (s === null ? null : new Date(`${s}T00:00:00Z`));

function keyBuffer(b64: string | undefined, name: string): Buffer {
  if (!b64) throw new Error(`${name} が tests/e2e/.env.e2e にありません`);
  return Buffer.from(b64, 'base64');
}

interface UserSpec {
  key: AccountKey;
  loginId: string;
  displayName: string;
  role: 'admin' | 'member' | 'viewer';
  isActive?: boolean;
  enrolled?: boolean;
  fresh?: boolean;
}

const USERS: UserSpec[] = [
  { key: 'admin', loginId: 'e2e-admin', displayName: 'E2E管理者', role: 'admin', enrolled: true },
  {
    key: 'adminFresh',
    loginId: 'e2e-admin-new',
    displayName: 'E2E新任管理者',
    role: 'admin',
    fresh: true,
  },
  { key: 'memberA', loginId: 'e2e-member-a', displayName: 'E2E担当者A', role: 'member' },
  { key: 'memberB', loginId: 'e2e-member-b', displayName: 'E2E担当者B', role: 'member' },
  { key: 'viewer', loginId: 'e2e-viewer', displayName: 'E2E閲覧者', role: 'viewer' },
  { key: 'outsider', loginId: 'e2e-outsider', displayName: 'E2E非メンバー', role: 'member' },
  {
    key: 'disabled',
    loginId: 'e2e-disabled',
    displayName: 'E2E無効ユーザー',
    role: 'member',
    isActive: false,
  },
];

interface TaskSpec {
  name: string;
  status: string;
  start: string | null;
  end: string | null;
  assignee?: AccountKey;
  process?: string;
  progress?: number;
  plannedHours?: string;
}

type PrismaAdapter = NonNullable<ConstructorParameters<typeof PrismaClient>[0]>['adapter'] & object;
type GanttTask = SeedState['ganttTasks'][number];

export async function seed(now: Date = new Date()): Promise<SeedState> {
  const { ownerUrl } = e2eDatabaseUrls();
  assertE2eDatabase(ownerUrl);
  const keys = e2eKeyEnv();
  const enrollKey = keyBuffer(keys['ENROLL_CODE_HMAC_KEY'], 'ENROLL_CODE_HMAC_KEY');
  const totpKeyEntry = (keys['TOTP_ENCRYPTION_KEYS'] ?? '').split(',')[0] ?? '';
  const [keyIdText, keyB64] = totpKeyEntry.split(':');
  const totpKeyId = Number(keyIdText);
  const ring = {
    keys: new Map([[totpKeyId, keyBuffer(keyB64, 'TOTP_ENCRYPTION_KEYS')]]),
    currentKeyId: totpKeyId,
  };

  // PrismaPg（ドライバーアダプター）は apps/api の依存。ルートからは見えないので apps/api から借りる
  const requireFromApi = createRequire(resolve(API_DIR, 'package.json'));
  const { PrismaPg } = requireFromApi('@prisma/adapter-pg') as {
    PrismaPg: new (config: { connectionString: string }) => PrismaAdapter;
  };
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: ownerUrl }) });
  const hasher = createPasswordHasher();

  try {
    // ---- 利用者 ----
    const accounts = {} as Record<AccountKey, Account>;
    const ids = {} as Record<AccountKey, string>;
    for (const u of USERS) {
      const id = randomUUID();
      const password = randomPassword();
      const secret = u.enrolled === true ? randomBytes(20) : undefined;
      const enrollmentCode = u.fresh === true ? generateEnrollmentCode() : undefined;
      await prisma.user.create({
        data: {
          id,
          loginId: u.loginId,
          displayName: u.displayName,
          role: u.role,
          isActive: u.isActive ?? true,
          passwordHash: await hasher.hash(password),
          mustChangePassword: u.fresh === true,
          initialPasswordExpiresAt:
            u.fresh === true ? new Date(now.getTime() + 72 * HOUR_MS) : null,
          passwordChangedAt: u.fresh === true ? null : now,
          ...(secret === undefined
            ? {}
            : {
                totpSecretEnc: asBytes(encryptTotpSecret(secret, id, ring)),
                totpEnrolledAt: now,
              }),
          ...(enrollmentCode === undefined
            ? {}
            : {
                mfaEnrollCodeHash: asBytes(hashEnrollmentCode(enrollKey, enrollmentCode)),
                mfaEnrollCodeExpiresAt: new Date(now.getTime() + DAY_MS),
              }),
        },
      });
      ids[u.key] = id;
      accounts[u.key] = {
        key: u.key,
        loginId: u.loginId,
        displayName: u.displayName,
        role: u.role,
        password,
        mustChangePassword: u.fresh === true,
        ...(secret === undefined ? {} : { totpSecretHex: secret.toString('hex') }),
        ...(enrollmentCode === undefined ? {} : { enrollmentCode }),
      };
    }

    // ---- 区分・状態（0005 の初期データを使う） ----
    const category = await prisma.category.findFirstOrThrow({
      where: { name: '新規開発', deletedAt: null },
    });
    const statuses = new Map(
      (await prisma.status.findMany({ where: { deletedAt: null } })).map((s) => [s.name, s.id]),
    );
    const statusId = (name: string): string => {
      const id = statuses.get(name);
      if (id === undefined) throw new Error(`状態 ${name} がありません`);
      return id;
    };

    // ---- プロジェクト・メンバー・工程 ----
    async function createProject(
      name: string,
      members: AccountKey[],
      processes: string[],
    ): Promise<{ ref: ProjectRef; processIds: Map<string, string> }> {
      const project = await prisma.project.create({
        data: {
          name,
          categoryId: category.id,
          startDate: toDate(jstDate(-30, now)),
          endDate: toDate(jstDate(60, now)),
          updatedById: ids.admin,
        },
      });
      for (const m of members) {
        await prisma.projectMember.create({
          data: { projectId: project.id, userId: ids[m], addedById: ids.admin },
        });
      }
      const processIds = new Map<string, string>();
      let order = 1;
      for (const p of processes) {
        const row = await prisma.process.create({
          data: { projectId: project.id, name: p, sortOrder: order++, updatedById: ids.admin },
        });
        processIds.set(p, row.id);
      }
      return { ref: { id: project.id, name }, processIds };
    }

    let sortCounter = 0;
    async function createTasks(
      projectId: string,
      processIds: Map<string, string>,
      specs: TaskSpec[],
    ): Promise<GanttTask[]> {
      const out: GanttTask[] = [];
      for (const t of specs) {
        const done = t.status === '完了';
        const row = await prisma.task.create({
          data: {
            projectId,
            ...(t.process === undefined ? {} : { processId: processIds.get(t.process) ?? null }),
            name: t.name,
            statusId: statusId(t.status),
            plannedStartDate: toDate(t.start),
            plannedEndDate: toDate(t.end),
            ...(t.plannedHours === undefined ? {} : { plannedHours: t.plannedHours }),
            ...(t.assignee === undefined ? {} : { plannedAssigneeId: ids[t.assignee] }),
            progress: done ? 100 : (t.progress ?? 0),
            // 並びの鍵（COLLATE "C" の文字列昇順）。登録順に a000, a001, …
            sortKey: `a${String(sortCounter++).padStart(3, '0')}`,
            createdById: ids.admin,
            updatedById: ids.admin,
          },
        });
        out.push({ id: row.id, name: t.name, plannedStartDate: t.start, plannedEndDate: t.end });
      }
      return out;
    }

    const main = await createProject(
      'E2E主要プロジェクト',
      ['memberA', 'memberB', 'viewer'],
      ['E2E要件', 'E2E設計'],
    );
    const second = await createProject('E2E第二プロジェクト', ['memberA'], []);
    const gantt = await createProject('E2Eガント試験', ['memberA', 'viewer'], ['E2E工程']);

    const d = (n: number): string => jstDate(n, now);
    // 期限の境界（期限間近日数 3）：昨日＝期限切れ、今日、3日後＝期限間近、4日後＝遠い
    await createTasks(main.ref.id, main.processIds, [
      {
        name: 'E2E期限切れ',
        status: '対応中',
        start: d(-10),
        end: d(-1),
        assignee: 'memberA',
        process: 'E2E要件',
        progress: 40,
        plannedHours: '8.00',
      },
      {
        name: 'E2E期限今日',
        status: '対応中',
        start: d(-5),
        end: d(0),
        assignee: 'memberA',
        process: 'E2E要件',
        progress: 60,
      },
      {
        name: 'E2E期限3日後',
        status: '未対応',
        start: d(0),
        end: d(3),
        assignee: 'memberB',
        process: 'E2E設計',
      },
      {
        name: 'E2E期限4日後',
        status: '未対応',
        start: d(1),
        end: d(4),
        assignee: 'memberB',
        process: 'E2E設計',
      },
      {
        name: 'E2E対応済み',
        status: '対応済み',
        start: d(-7),
        end: d(7),
        assignee: 'memberA',
        progress: 80,
      },
      {
        name: 'E2E確認済み',
        status: '確認済み',
        start: d(-8),
        end: d(2),
        assignee: 'memberB',
        progress: 90,
      },
      { name: 'E2E完了', status: '完了', start: d(-20), end: d(-10), assignee: 'memberA' },
      { name: 'E2E日付なし', status: '未対応', start: null, end: null },
    ]);
    await createTasks(second.ref.id, second.processIds, [
      { name: 'E2E第二タスク', status: '未対応', start: d(2), end: d(9), assignee: 'memberA' },
    ]);
    // ガント（TC-238・239 の下準備）：開始・終了あり、期限切れ、開始日なし、日付なし
    const ganttTasks = await createTasks(gantt.ref.id, gantt.processIds, [
      {
        name: 'E2Eガント通常',
        status: '対応中',
        start: d(-3),
        end: d(5),
        assignee: 'memberA',
        process: 'E2E工程',
        progress: 30,
      },
      {
        name: 'E2Eガント長期',
        status: '未対応',
        start: d(-10),
        end: d(20),
        assignee: 'memberA',
        process: 'E2E工程',
      },
      {
        name: 'E2Eガント期限切れ',
        status: '対応中',
        start: d(-15),
        end: d(-2),
        process: 'E2E工程',
        progress: 50,
      },
      { name: 'E2Eガント開始日なし', status: '未対応', start: null, end: d(6), process: 'E2E工程' },
      { name: 'E2Eガント日付なし', status: '未対応', start: null, end: null },
    ]);

    const state: SeedState = {
      createdAt: now.toISOString(),
      accounts,
      projects: { main: main.ref, second: second.ref, gantt: gantt.ref },
      ganttTasks,
    };
    mkdirSync(dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    return state;
  } finally {
    await prisma.$disconnect();
  }
}
