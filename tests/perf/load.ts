/**
 * 負荷生成・計測（NFR-001〜004 の予備測定。テスト計画書 10.2・TC-301〜304）。Node 標準の fetch だけで動く（依存の追加なし）。
 *
 *   pnpm perf:load --scenario=smoke                  動作確認（2 人・各 2 回。数秒）
 *   pnpm perf:load --scenario=mixed --vus=20 --iterations=100   NFR-001・002（画面 4 種・更新 3 種を 20 名同時で各 100 回）
 *   pnpm perf:load --scenario=mixed --profile=standard   NFR-002（TC-302。テスト計画書 4.4.1 の 20 名の型：間隔 平均 5 秒・3 秒ずつ＋0〜5 秒で開始をずらす・最後の 1 人の開始から 30 秒後を定常状態として、各操作が 100 回そろうまで。503 は再送せず、p95 に 1 秒超として入れる。503 の件数は操作ごとに表示）
 *   pnpm perf:load --scenario=background --profile=standard --duration-s=1500   NFR-001 の背景負荷（render.ts と同時に別のウィンドウで流し、--duration-s で止める）
 *   pnpm perf:load --scenario=read|write|sync        一部だけ
 *   pnpm perf:load --scenario=csv-export             NFR-003 出力（5,000 行・20,000 行を各 3 回）
 *   pnpm perf:load --scenario=csv-import             NFR-003 取り込み（5,000 行を 3 回。管理者。データが増えるので終わったら再投入）
 *   pnpm perf:load --scenario=conflict --vus=20 --attempts=1000   NFR-022（同じタスクへの同時更新。黙って失われた更新が 0 件か。データが変わるので終わったら再投入）
 *   pnpm perf:load --scenario=reorder --moves=1000      SEC-082（同じすき間への繰り返し移動と列の振り直し。データが変わるので終わったら再投入）
 *   pnpm perf:load --scenario=kanban-all --vus=20       SEC-083（絞り込みなしのかんばんの全件返却。管理者 5 回＋担当者 20 名同時 3 巡）
 *   pnpm perf:load --scenario=stress --vus=40        想定ピークの 2 倍（mixed を人数だけ変えて実行する別名）
 *
 * 主なオプション：--base-url（既定 http://127.0.0.1:3200）／--vus（既定 20）／--iterations（1 種類あたりの総回数。既定 100）
 *   --think-ms（1 回ごとの待ち時間の平均。既定 1000、--profile=standard では 5000。0.5〜1.5 倍で揺らす）／--sync-interval-ms（既定 20000）／--label
 *   --profile=standard／--ramp-step-ms（開始のずらし。標準 3000）／--start-jitter-ms（標準 5000）／--warmup-ms（標準 30000。最後の 1 人の開始から）／--duration-s
 * 計測するのは「要求を出してから応答の本文を最後まで受け取るまで」の時間（API の応答時間）。
 * ブラウザの描画を含む「表示完了」は含まない（README の 3 章）。結果は tests/perf/.output/ に JSON で残す。
 *
 * 安全：既定では 127.0.0.1／localhost だけに送る。それ以外（stg など）は --allow-remote=<ホスト名> が要る
 * （正式測定で、環境の管理者の許可を得たときだけ使う）。本番には使わない。ポート 3000・3100・5173・5273 には送らない。
 * 利用者の資格は tests/perf/.state（git 管理外）から読む。仮想利用者ごとに X-Forwarded-For を変える（接続元 IP ごとの回数制限を避け、
 * 実際の複数の利用者に近づけるため。サーバーは TRUST_PROXY_HOPS=1。pnpm perf:serve の既定）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertSafeTarget,
  perfFetch,
  OUTPUT_DIR,
  PERF_API_PORT,
  createRng,
  loadPerfState,
  summarize,
  totpCodeForStep,
  type PerfState,
  type Rng,
  type Stats,
} from './support.js';

// ---- 引数 ----
const args = process.argv.slice(2);
const argOf = (name: string): string | undefined =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const scenario = argOf('scenario') ?? 'smoke';
const baseUrl = (argOf('base-url') ?? `http://127.0.0.1:${PERF_API_PORT}`).replace(/\/$/, '');
const smoke = scenario === 'smoke';
const VUS = Number(argOf('vus') ?? (smoke ? 2 : 20));
const ITERATIONS = Number(argOf('iterations') ?? (smoke ? 2 : 100));
// --profile=standard：テスト計画書 4.4.1 の 20 名の利用の型（NFR-001 の背景・NFR-002）。操作の間隔 平均 5 秒、
// 1 人目から 3 秒ずつ + 各自 0〜5 秒の乱数で開始をずらし、最後の 1 人が始めてから 30 秒後を定常状態として集計する。
const PROFILE = argOf('profile');
if (PROFILE !== undefined && PROFILE !== 'standard') {
  throw new Error('--profile は standard だけです');
}
const STD = PROFILE === 'standard';
const THINK_MS = Number(argOf('think-ms') ?? (smoke ? 100 : STD ? 5000 : 1000));
const RAMP_STEP_MS = Number(argOf('ramp-step-ms') ?? (STD ? 3000 : 0));
const START_JITTER_MS = Number(argOf('start-jitter-ms') ?? (STD ? 5000 : 0));
const WARMUP_MS = Number(argOf('warmup-ms') ?? (STD ? 30_000 : 0));
/** 指定すると、定常状態の件数にかかわらず、全員の開始からこの秒数で止める（NFR-001 の背景負荷。render.ts と同時に流す）。 */
const DURATION_S = argOf('duration-s') === undefined ? undefined : Number(argOf('duration-s'));
/** 開始のずらしを使うか（使うと、定常状態の集計と、件数がそろうまで続ける動きになる）。 */
const RAMPED = RAMP_STEP_MS > 0 || START_JITTER_MS > 0 || WARMUP_MS > 0 || DURATION_S !== undefined;
const SYNC_INTERVAL_MS = Number(argOf('sync-interval-ms') ?? 20_000);
const LABEL = argOf('label') ?? scenario;
// 出力のファイル名に入るので、文字を制限する（パスを含められないように。SECT-008）
if (!/^[A-Za-z0-9_-]{1,40}$/.test(LABEL)) {
  throw new Error('--label は英数字・_・- の 1〜40 文字にしてください');
}
const RNG_SEED = Number(argOf('seed') ?? 7);

// ---- 送信先の安全弁 ----
const target = new URL(baseUrl);
assertSafeTarget(target, argOf('allow-remote')); // support.ts（本番を表す名前の拒否・stg の名前の確認。SECG-004）
const ORIGIN = target.origin;

// ---- HTTP ----
interface Res {
  status: number;
  ms: number;
  bytes: number;
  json?: unknown;
}

class Client {
  cookie = '';
  csrf = '';
  constructor(
    readonly loginId: string,
    readonly ip: string,
  ) {}

  async call(
    method: string,
    path: string,
    opts: { query?: [string, string][]; body?: unknown; form?: FormData; parse?: boolean } = {},
  ): Promise<Res> {
    const url = new URL(`${baseUrl}/api/v1${path}`);
    for (const [k, v] of opts.query ?? []) url.searchParams.append(k, v);
    const headers: Record<string, string> = {
      origin: ORIGIN,
      'x-forwarded-for': this.ip,
      accept: 'application/json',
    };
    if (this.cookie !== '') headers['cookie'] = this.cookie;
    if (this.csrf !== '' && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    let body: FormData | string | undefined;
    if (opts.form !== undefined) body = opts.form;
    else if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    const t0 = performance.now();
    let res: Response;
    let buf: Buffer;
    try {
      res = await perfFetch(url, {
        // 3xx は追わず、誤りとして数える（SEC-198。record の okStatuses に 3xx は無い）
        method,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      buf = Buffer.from(await res.arrayBuffer());
    } catch {
      // 通信の失敗（接続の拒否・切断）は、測定全体を止めず、誤りとして数える（status 0）
      return { status: 0, ms: performance.now() - t0, bytes: 0, json: undefined };
    }
    const ms = performance.now() - t0;
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-sid='));
    if (setCookie !== undefined) this.cookie = setCookie.split(';')[0] as string;
    let json: unknown;
    if (opts.parse !== false && res.headers.get('content-type')?.includes('json') === true) {
      try {
        json = JSON.parse(buf.toString('utf8'));
      } catch {
        json = undefined;
      }
    }
    return { status: res.status, ms, bytes: buf.length, json };
  }

  async login(password: string, totpSecretHex?: string): Promise<{ cursor: number }> {
    const r = await this.call('POST', '/auth/login', { body: { loginId: this.loginId, password } });
    if (r.status !== 200) throw new Error(`ログイン失敗 ${this.loginId}: HTTP ${r.status}`);
    let s = r.json as { csrfToken: string; cursor: number; state: string };
    this.csrf = s.csrfToken;
    if (totpSecretHex !== undefined) {
      let mfaRetries = 0;
      // 同じ区間のコードは再利用できない。直前の区間より後になるまで待つ
      const secret = Buffer.from(totpSecretHex, 'hex');
      for (;;) {
        const step = Math.floor(Date.now() / 30_000);
        if (step > lastTotpStep) {
          lastTotpStep = step;
          const v = await this.call('POST', '/auth/mfa/verify', {
            body: { code: totpCodeForStep(secret, step) },
          });
          // 直前の実行が同じ 30 秒の区間のコードを使っていると 401（再利用の拒否）。次の区間まで待って 2 回まで再試行する
          if (v.status === 401 && ++mfaRetries <= 2) continue;
          if (v.status !== 200) throw new Error(`第二要素の確認に失敗 HTTP ${v.status}`);
          s = v.json as typeof s;
          this.csrf = s.csrfToken;
          break;
        }
        await sleep((step + 1) * 30_000 - Date.now() + 300);
      }
    }
    return { cursor: s.cursor };
  }
}
let lastTotpStep = 0;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---- 計測の記録 ----
interface Series {
  /** 成功した応答の所要時間。 */
  durations: number[];
  /**
   * p95 の計算に使う値。成功は所要時間、失敗（503 を含む 4xx・5xx・通信の失敗）は除かずに「目標を超えた値」（目標 ＋ 1 ms 以上）として入れる
   * （テスト計画書 4.4.2・4.4.3）。
   */
  all: number[];
  errors: number;
  /** 503（混み合っている旨の応答。再送しない）の件数。 */
  busy503: number;
  statuses: Record<string, number>;
  bytes: number[];
}
const newSeries = (): Series => ({
  durations: [],
  all: [],
  errors: 0,
  busy503: 0,
  statuses: {},
  bytes: [],
});
/** 定常状態の集計。 */
const series = new Map<string, Series>();
/** 暖機の間（定常状態の前）の記録。合否に使わず、参考として JSON に残す。 */
const warmSeries = new Map<string, Series>();
/** 定常状態の始まり（performance.now()）。null のあいだは、すべてを定常状態として扱う（従来の動き）。 */
let steadyFromMs: number | null = null;
function record(name: string, r: Res, okStatuses: readonly number[] = [200, 201, 204]): void {
  const into = steadyFromMs !== null && performance.now() < steadyFromMs ? warmSeries : series;
  let s = into.get(name);
  if (s === undefined) {
    s = newSeries();
    into.set(name, s);
  }
  s.statuses[String(r.status)] = (s.statuses[String(r.status)] ?? 0) + 1;
  const tg = TARGETS[name];
  if (okStatuses.includes(r.status)) {
    s.durations.push(r.ms);
    s.all.push(r.ms);
    s.bytes.push(r.bytes);
  } else {
    s.errors++;
    if (r.status === 503) s.busy503++;
    if (tg !== undefined && tg.stat === 'p95') s.all.push(Math.max(r.ms, tg.limitMs + 1));
  }
}

/** 目標値（ms）。NFR-001・002：p95。NFR-003：各回の最大（3 回すべて）。 */
const TARGETS: Record<string, { limitMs: number; stat: 'p95' | 'max'; nfr: string }> = {
  list: { limitMs: 2000, stat: 'p95', nfr: 'NFR-001' },
  kanban: { limitMs: 2000, stat: 'p95', nfr: 'NFR-001' },
  gantt: { limitMs: 2000, stat: 'p95', nfr: 'NFR-001' },
  dashboard: { limitMs: 2000, stat: 'p95', nfr: 'NFR-001' },
  'task-save': { limitMs: 1000, stat: 'p95', nfr: 'NFR-002' },
  'card-move': { limitMs: 1000, stat: 'p95', nfr: 'NFR-002' },
  'gantt-drag': { limitMs: 1000, stat: 'p95', nfr: 'NFR-002' },
  'reorder-move': { limitMs: 1000, stat: 'p95', nfr: 'SEC-082' },
  'csv-export-5000': { limitMs: 10_000, stat: 'max', nfr: 'NFR-003' },
  'csv-import-5000-validate+commit': { limitMs: 60_000, stat: 'max', nfr: 'NFR-003' },
};

// ---- 仮想利用者 ----
interface MyTask {
  id: string;
  version: number;
  statusId: string;
  hasDates: boolean;
  start: string | null;
  end: string | null;
}

const addDays = (d: string, n: number): string => {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

interface Plan {
  /** 操作名 → この VU が行う回数 */
  quota: Map<string, number>;
}

function shareOf(total: number, vu: number, vus: number): number {
  return Math.floor(total / vus) + (vu < total % vus ? 1 : 0);
}

async function runVu(
  idx: number,
  state: PerfState,
  ops: readonly string[],
  withSync: boolean,
  startGate: Promise<void>,
  startOffsetMs: number,
  shared: RunShared,
): Promise<void> {
  const rng: Rng = createRng(RNG_SEED + idx);
  const loginId = state.members[idx % state.members.length] as string;
  const c = new Client(loginId, `10.20.${Math.floor(idx / 250)}.${(idx % 250) + 1}`);
  const { cursor: initialCursor } = await c.login(state.password);
  let cursor = initialCursor;
  const P = state.projects;
  const plan: Plan = { quota: new Map(ops.map((o) => [o, shareOf(ITERATIONS, idx, VUS)])) };

  // 更新の対象：一覧用プロジェクトのうち、自分の担当分（idx % VUS）。日付のあるものを先に使う
  const mine: MyTask[] = [];
  if (ops.some((o) => ['task-save', 'card-move', 'gantt-drag'].includes(o))) {
    const r = await c.call('GET', '/tasks', {
      query: [
        ['projectId', P.list.id],
        ['limit', '1000'],
      ],
    });
    const items = (r.json as { items: Record<string, unknown>[] }).items;
    items.forEach((t, i) => {
      if (i % VUS !== idx) return;
      mine.push({
        id: t['id'] as string,
        version: t['version'] as number,
        statusId: (t['status'] as { id: string }).id,
        hasDates: t['plannedStartDate'] !== null && t['plannedEndDate'] !== null,
        start: t['plannedStartDate'] as string | null,
        end: t['plannedEndDate'] as string | null,
      });
    });
  }
  const dated = mine.filter((t) => t.hasDates);
  const pickTask = (needDates: boolean): MyTask | undefined =>
    rng.pick(needDates && dated.length > 0 ? dated : mine);

  // 自分の動きが終わったときに、自分の変更の確認だけを止める（他の人の確認は続ける）
  const stopSync = { stopped: false };
  const sync = async (): Promise<void> => {
    while (!stopSync.stopped) {
      await sleep(SYNC_INTERVAL_MS * (0.9 + rng.next() * 0.2));
      if (stopSync.stopped) return;
      const r = await c.call('GET', '/sync', { query: [['since', String(cursor)]] });
      record('sync', r);
      const cur = (r.json as { cursor?: number } | undefined)?.cursor;
      if (typeof cur === 'number') cursor = cur;
    }
  };

  await startGate;
  if (startOffsetMs > 0) await sleep(startOffsetMs); // 開始のずらし
  const syncing = withSync ? sync() : Promise.resolve();

  const doOp = async (op: string): Promise<void> => {
    switch (op) {
      case 'list':
        record(
          op,
          await c.call('GET', '/tasks', {
            query: [
              ['projectId', P.list.id],
              ['limit', '1000'],
            ],
          }),
        );
        return;
      case 'kanban':
        record(op, await c.call('GET', '/views/kanban', { query: [['projectId', P.kanban.id]] }));
        return;
      case 'gantt':
        record(op, await c.call('GET', '/views/gantt', { query: [['projectId', P.gantt.id]] }));
        return;
      case 'dashboard':
        record(op, await c.call('GET', '/views/dashboard'));
        return;
      case 'task-save': {
        const t = pickTask(false);
        if (t === undefined) return;
        const r = await c.call('PATCH', `/tasks/${t.id}`, {
          body: {
            version: t.version,
            progress: rng.int(0, 100),
            memo: `負荷試験 ${rng.int(1, 1e6)}`,
          },
        });
        record(op, r);
        const v = (r.json as { version?: number } | undefined)?.version;
        if (typeof v === 'number') t.version = v;
        return;
      }
      case 'gantt-drag': {
        const t = pickTask(true);
        if (t === undefined || t.start === null || t.end === null) return;
        const shift = rng.pick([-1, 1]);
        const start = addDays(t.start, shift);
        const end = addDays(t.end, shift);
        const r = await c.call('PATCH', `/tasks/${t.id}`, {
          body: { version: t.version, plannedStartDate: start, plannedEndDate: end },
        });
        record(op, r);
        const v = (r.json as { version?: number } | undefined)?.version;
        if (typeof v === 'number') {
          t.version = v;
          t.start = start;
          t.end = end;
        }
        return;
      }
      case 'card-move': {
        const t = pickTask(false);
        if (t === undefined) return;
        const dest = rng.pick(state.statusIds.filter((s) => s !== t.statusId));
        // 移動先の列に自分のタスクがあれば、その直後に挿入する（途中への挿入。なければ列の末尾）
        const neighbor = mine.find((m) => m.statusId === dest && m.id !== t.id);
        const r = await c.call('POST', `/tasks/${t.id}/move`, {
          body: {
            version: t.version,
            statusId: dest,
            ...(neighbor === undefined ? {} : { afterTaskId: neighbor.id }),
          },
        });
        record(op, r);
        const v = (r.json as { version?: number } | undefined)?.version;
        if (typeof v === 'number') {
          t.version = v;
          t.statusId = dest;
        }
        return;
      }
      default:
        throw new Error(`未知の操作 ${op}`);
    }
  };

  if (RAMPED) {
    // 開始をずらす型：操作を順不同に 1 巡ずつ繰り返し、定常状態で各操作が ITERATIONS 回そろうまで（または --duration-s まで）続ける
    const targeted = ops.filter((o) => TARGETS[o] !== undefined);
    while (!shared.isDone(targeted)) {
      const round = [...ops];
      for (let i = round.length - 1; i > 0; i--) {
        const j = rng.int(0, i);
        [round[i], round[j]] = [round[j] as string, round[i] as string];
      }
      for (const op of round) {
        if (shared.isDone(targeted)) break;
        await doOp(op);
        if (THINK_MS > 0) await sleep(THINK_MS * (0.5 + rng.next()));
      }
    }
    stopSync.stopped = true;
    await syncing.catch(() => undefined);
    return;
  }
  for (;;) {
    const remaining = [...plan.quota.entries()].filter(([, n]) => n > 0).map(([op]) => op);
    if (remaining.length === 0) break;
    // 残りの操作を順不同で 1 巡する
    for (const op of rng.pick([remaining, [...remaining].reverse()])) {
      if ((plan.quota.get(op) ?? 0) <= 0) continue;
      plan.quota.set(op, (plan.quota.get(op) ?? 0) - 1);
      await doOp(op);
      if (THINK_MS > 0) await sleep(THINK_MS * (0.5 + rng.next()));
    }
  }
  stopSync.stopped = true;
  await syncing.catch(() => undefined);
}

interface RunShared {
  /** 全員が止まってよいか：--duration-s を過ぎた、または定常状態で各操作が ITERATIONS 回そろった。 */
  isDone(targetedOps: readonly string[]): boolean;
}

async function runConcurrent(
  state: PerfState,
  ops: readonly string[],
  withSync: boolean,
): Promise<void> {
  let open!: () => void;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  // ログインを先に済ませ（回数制限・Argon2 の混雑を計測に入れない）、全員がそろってから開始する
  const offsets = Array.from(
    { length: VUS },
    (_, i) => i * RAMP_STEP_MS + createRng(RNG_SEED + 5000 + i).int(0, START_JITTER_MS),
  );
  let stopAt = Number.POSITIVE_INFINITY;
  const shared: RunShared = {
    isDone: (targetedOps) => {
      if (performance.now() >= stopAt) return true;
      if (DURATION_S !== undefined) return false;
      return targetedOps.every((op) => (series.get(op)?.all.length ?? 0) >= ITERATIONS);
    },
  };
  const vus = Array.from({ length: VUS }, (_, i) =>
    runVu(i, state, ops, withSync, gate, offsets[i] as number, shared),
  );
  await sleep(Math.min(30_000, 1500 + VUS * 150));
  const opened = performance.now();
  if (RAMPED) {
    steadyFromMs = opened + Math.max(...offsets) + WARMUP_MS;
    if (DURATION_S !== undefined) stopAt = opened + DURATION_S * 1000;
    process.stdout.write(
      `開始のずらし：最後の 1 人は ${(Math.max(...offsets) / 1000).toFixed(1)} 秒後に開始。定常状態の集計は開始から ${((Math.max(...offsets) + WARMUP_MS) / 1000).toFixed(1)} 秒後から\n`,
    );
  }
  open();
  const t0 = performance.now();
  await Promise.all(vus);
  process.stdout.write(`実行時間 ${((performance.now() - t0) / 1000).toFixed(1)} 秒\n`);
}

// ---- CSV ----
async function adminClient(state: PerfState): Promise<Client> {
  const c = new Client(state.admin.loginId, '10.30.0.1');
  await c.login(state.password, state.admin.totpSecretHex);
  return c;
}

async function runCsvExport(state: PerfState): Promise<void> {
  const c = await adminClient(state);
  const repeats = smoke ? 1 : 3;
  for (let i = 0; i < repeats; i++) {
    const r5 = await c.call('GET', '/tasks/export', {
      query: state.csv5000ProjectIds.map((id) => ['projectId', id] as [string, string]),
      parse: false,
    });
    record('csv-export-5000', r5);
    // 全プロジェクト（前提規模の全件。20,000 行）。管理者はすべて見える
    const rAll = await c.call('GET', '/tasks/export', { parse: false });
    record('csv-export-all', rAll);
    await sleep(1500); // 1 分あたりの回数と同時 1 本の枠を空けるための間隔
  }
}

function buildCsv(rows: number, projects: number, tag: string): Buffer {
  const lines = ['案件区分,案件名,タスク,予定納期,予定工数(h)'];
  for (let i = 0; i < rows; i++) {
    const p = (i % projects) + 1;
    lines.push(
      `新規開発,PERF-IMPORT-${tag}-${p},取り込み試験タスク ${i + 1},2026-12-${String((i % 28) + 1).padStart(2, '0')},4.00`,
    );
  }
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}

async function runCsvImport(state: PerfState): Promise<void> {
  const c = await adminClient(state);
  const repeats = smoke ? 1 : 3;
  const rows = smoke ? 50 : 5000;
  for (let i = 0; i < repeats; i++) {
    const tag = `${Date.now().toString(36)}${i}`;
    const csv = buildCsv(rows, 5, tag);
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(csv)], { type: 'text/csv' }), `perf-${tag}.csv`);
    const v = await c.call('POST', '/csv-imports', { form });
    record('csv-import-validate', v);
    if (v.status !== 201) continue;
    const sum = v.json as { id: string; version: number };
    const k = await c.call('POST', `/csv-imports/${sum.id}/commit`, {
      body: { version: sum.version },
    });
    record('csv-import-commit', k);
    record('csv-import-5000-validate+commit', { ...k, ms: v.ms + k.ms });
  }
}

// ---- 同時更新で更新が失われないこと（NFR-022・TC-322） ----
/** 「反映されたのに残っていない」更新の件数と内訳。null＝この試験を実行していない。 */
let conflictVerdict: {
  attempts: number;
  reflected: number;
  informed: number;
  other: number;
  lost: number;
  busyRetries: number;
} | null = null;

/**
 * 20 名（--vus）が、同じプロジェクトの少数のタスク（--hot。既定 5 件）に、合計 --attempts 回（既定 1,000 回）の更新を同時に送る。
 * 各回：最新の版を読む → その版で更新（メモに一意の印を書く）。応答は ①200（反映）②409 VERSION_CONFLICT（競合として知らされた）③それ以外（誤り）。
 * 終了後に各タスクを読み直し、「版 ＝ 開始時の版 ＋ 200 の回数」かつ「メモ ＝ 最後に 200 を受けた更新の印」であれば、黙って失われた更新は 0 件。
 * 他の人が同じタスクを更新していない前提（測定の専用の DB。更新の試験なので終わったら再投入）。
 */
async function runConflict(state: PerfState): Promise<void> {
  const ATTEMPTS = Number(argOf('attempts') ?? (smoke ? 40 : 1000));
  const HOT = Number(argOf('hot') ?? 5);
  const clients = await Promise.all(
    Array.from({ length: VUS }, async (_, i) => {
      const c = new Client(
        state.members[i % state.members.length] as string,
        `10.40.${Math.floor(i / 250)}.${(i % 250) + 1}`,
      );
      await c.login(state.password);
      return c;
    }),
  );
  const first = clients[0] as Client;
  const list = await first.call('GET', '/tasks', {
    query: [
      ['projectId', state.projects.list.id],
      ['limit', String(HOT)],
    ],
  });
  const hot = (list.json as { items: { id: string; version: number }[] }).items.slice(0, HOT);
  if (hot.length < HOT) throw new Error('更新の対象のタスクが足りません');
  const initial = new Map(hot.map((t) => [t.id, t.version]));
  const wins = new Map<string, { version: number; memo: string }[]>();
  let reflected = 0;
  let informed = 0;
  let other = 0;
  let busyRetries = 0;
  let next = 0;
  const worker = async (vu: number): Promise<void> => {
    const c = clients[vu] as Client;
    const rng = createRng(RNG_SEED + 1000 + vu);
    for (;;) {
      const n = next++;
      if (n >= ATTEMPTS) return;
      const t = rng.pick(hot);
      // 混雑（503。書き込みの待ちが満杯）は反映されず利用者にも知らされるので、更新の消失ではない。実際の画面と同じく、待ってから最新の版を読み直して再送する
      let r!: Res;
      let memo = '';
      let readFailed = false;
      for (let tries = 0; tries < 60; tries++) {
        const cur = await c.call('GET', `/tasks/${t.id}`);
        const ver = (cur.json as { version?: number } | undefined)?.version;
        if (cur.status !== 200 || typeof ver !== 'number') {
          other++;
          record('conflict-read', cur);
          readFailed = true;
          break;
        }
        memo = `同時更新 ${vu}-${n}`;
        r = await c.call('PATCH', `/tasks/${t.id}`, { body: { version: ver, memo } });
        if (r.status !== 503) break;
        busyRetries++;
        await sleep(200 + rng.next() * 300);
      }
      if (readFailed) continue;
      record('conflict-update', r, [200, 409, 503]);
      if (r.status === 200) {
        reflected++;
        const v = (r.json as { version?: number }).version;
        if (typeof v !== 'number') {
          other++;
          continue;
        }
        const arr = wins.get(t.id) ?? [];
        arr.push({ version: v, memo });
        wins.set(t.id, arr);
      } else if (
        r.status === 409 &&
        (r.json as { code?: string } | undefined)?.code === 'VERSION_CONFLICT'
      ) {
        informed++;
      } else {
        other++;
      }
    }
  };
  await Promise.all(Array.from({ length: VUS }, (_, vu) => worker(vu)));
  // 終了後の確認：反映された更新が、すべて残っている（版が連続し、最後の版のメモが最後の更新のもの）
  let lost = 0;
  for (const t of hot) {
    const got = await first.call('GET', `/tasks/${t.id}`);
    const body = got.json as { version: number; memo: string | null };
    const mine = (wins.get(t.id) ?? []).sort((a, b) => a.version - b.version);
    const expectedVersion = (initial.get(t.id) as number) + mine.length;
    const versions = mine.map((w) => w.version);
    const contiguous = versions.every((v, i) => v === (initial.get(t.id) as number) + i + 1);
    if (body.version !== expectedVersion || !contiguous)
      lost += Math.abs(expectedVersion - body.version) || 1;
    else if (mine.length > 0 && body.memo !== (mine[mine.length - 1] as { memo: string }).memo)
      lost++;
  }
  conflictVerdict = { attempts: ATTEMPTS, reflected, informed, other, lost, busyRetries };
  process.stdout.write(
    `同時更新：試行 ${ATTEMPTS}（反映 ${reflected}／競合として通知 ${informed}／それ以外 ${other}）、混雑（503）で再送 ${busyRetries} 回、黙って失われた更新 ${lost} 件
`,
  );
}

// ---- 列の振り直し（SEC-082・TC-304・CO-26） ----
/**
 * 同じすき間へ繰り返し移動して、順序キーが長くなり、列全体の振り直しが起きたときの所要を測る。
 * かんばん用プロジェクトの 1 つの列で、カード A の直後に P・Q の 2 枚を置き、P を「A と Q の間」へ、次に Q を「A と P の間」へ、と交互に動かす
 * （毎回すき間が半分になり、キーが伸びて 64 文字を超えると振り直しが起きる）。--moves（既定 1,000）回。管理者。データが変わる（再投入）。
 * 並行して別の利用者が 250ms ごとに別のタスクを保存し（書き込みのロックの待ち）、振り直しの間の他の人への影響（reorder-probe-write の max）を見る。
 * 動かす応答（reorder-move）は p95 1,000 ms 以内で判定する。1 回だけ突出して遅い値（振り直し）は max に出る。
 */
async function runReorder(state: PerfState): Promise<void> {
  const MOVES = Number(argOf('moves') ?? (smoke ? 30 : 1000));
  const admin = await adminClient(state);
  const list = await admin.call('GET', '/tasks', {
    query: [
      ['projectId', state.projects.kanban.id],
      ['limit', '1000'],
    ],
  });
  const items = (list.json as { items: { id: string; version: number; status: { id: string } }[] })
    .items;
  const destStatus = (items[0] as { status: { id: string } }).status.id;
  const anchor = items.find((t) => t.status.id === destStatus);
  const movers = items.filter((t) => t.status.id !== destStatus).slice(0, 2);
  if (anchor === undefined || movers.length < 2)
    throw new Error('振り直しの試験に使うカードが足りません');
  const [p, q] = movers as [(typeof items)[number], (typeof items)[number]];
  const move = async (t: (typeof items)[number], body: Record<string, unknown>): Promise<Res> => {
    const r = await admin.call('POST', `/tasks/${t.id}/move`, {
      body: { version: t.version, statusId: destStatus, ...body },
    });
    const v = (r.json as { version?: number } | undefined)?.version;
    if (typeof v === 'number') t.version = v;
    return r;
  };
  // 準備：A の直後に Q、その直後（A と Q の間ではなく A の直後）に P。並びは A, P, Q
  await move(q, { afterTaskId: anchor.id });
  await move(p, { afterTaskId: anchor.id });

  const probeClient = new Client(state.members[0] as string, '10.60.0.1');
  await probeClient.login(state.password);
  const probeList = await probeClient.call('GET', '/tasks', {
    query: [
      ['projectId', state.projects.list.id],
      ['limit', '1'],
    ],
  });
  const probeTask = (probeList.json as { items: { id: string; version: number }[] }).items[0];
  let running = true;
  const probe = (async (): Promise<void> => {
    while (running && probeTask !== undefined) {
      const r = await probeClient.call('PATCH', `/tasks/${probeTask.id}`, {
        body: { version: probeTask.version, memo: `probe ${Date.now()}` },
      });
      record('reorder-probe-write', r);
      const v = (r.json as { version?: number } | undefined)?.version;
      if (typeof v === 'number') probeTask.version = v;
      await sleep(250);
    }
  })();
  let slow = 0;
  for (let i = 0; i < MOVES; i++) {
    // 準備の後の並びは A, P, Q。i=0：Q を A と P の間へ（A, Q, P）、i=1：P を A と Q の間へ（A, P, Q）…と交互に動かす。
    // どの回も実際に位置が変わり、毎回、A とすぐ後のカードの間のすき間が半分になる
    const [mover, other] = i % 2 === 0 ? [q, p] : [p, q];
    const r = await move(mover, { afterTaskId: anchor.id, beforeTaskId: other.id });
    record('reorder-move', r);
    if (r.ms > 500) slow++;
    await sleep(120); // 接続元 IP ごとの回数制限（一般 600 回/分）に当たらない間隔
  }
  running = false;
  await probe;
  process.stdout
    .write(`列の振り直し：${MOVES} 回の移動のうち 500ms を超えたもの ${slow} 回（振り直しの疑い）
`);
}

// ---- かんばんの全件返却（SEC-083・CO-26） ----
/**
 * 絞り込みなしの GET /views/kanban（自分の範囲の全カード）を測る。管理者は全プロジェクト（前提規模で 20,000 件）。
 * 管理者 1 名が 5 回（reorder 等の前の状態で）、続いて担当者 --vus 名が同時に 3 巡。応答の大きさ（bytes）も出す。
 * サーバーのメモリは別のウィンドウで記録する（Get-Process node の WorkingSet64）。
 */
async function runKanbanAll(state: PerfState): Promise<void> {
  const admin = await adminClient(state);
  const rounds = smoke ? 1 : 5;
  for (let i = 0; i < rounds; i++) {
    record('kanban-all-admin', await admin.call('GET', '/views/kanban', { parse: false }));
    await sleep(500);
  }
  const clients = await Promise.all(
    Array.from({ length: VUS }, async (_, i) => {
      const c = new Client(state.members[i % state.members.length] as string, `10.70.0.${i + 1}`);
      await c.login(state.password);
      return c;
    }),
  );
  for (let round = 0; round < (smoke ? 1 : 3); round++) {
    const rs = await Promise.all(
      clients.map((c) => c.call('GET', '/views/kanban', { parse: false })),
    );
    for (const r of rs) record('kanban-all-members', r);
    await sleep(1000);
  }
}

// ---- 実行と報告 ----
function fmt(n: number): string {
  return Number.isNaN(n) ? '-' : n.toFixed(0);
}

async function main(): Promise<void> {
  const state = await loadPerfState();
  process.stdout.write(
    `送信先 ${ORIGIN}／シナリオ ${scenario}／仮想利用者 ${VUS}／1 種類あたり ${ITERATIONS} 回／待ち ${THINK_MS}ms\n`,
  );
  // 疎通の確認（無ければ早く止める）
  const health = await perfFetch(`${baseUrl}/healthz`).catch(() => null);
  if (health === null || health.status >= 300)
    throw new Error(`${baseUrl} に接続できません。pnpm perf:serve を起動してください`);

  const t0 = new Date();
  switch (scenario) {
    case 'smoke':
      await runConcurrent(
        state,
        ['list', 'kanban', 'gantt', 'dashboard', 'task-save', 'card-move', 'gantt-drag'],
        false,
      );
      await runCsvExport(state);
      break;
    case 'read':
      await runConcurrent(state, ['list', 'kanban', 'gantt', 'dashboard'], true);
      break;
    case 'write':
      await runConcurrent(state, ['task-save', 'card-move', 'gantt-drag'], true);
      break;
    case 'mixed':
    case 'background':
    case 'stress':
      await runConcurrent(
        state,
        ['list', 'kanban', 'gantt', 'dashboard', 'task-save', 'card-move', 'gantt-drag'],
        true,
      );
      break;
    case 'sync':
      await runConcurrent(state, ['dashboard'], true);
      break;
    case 'csv-export':
      await runCsvExport(state);
      break;
    case 'reorder':
      await runReorder(state);
      break;
    case 'kanban-all':
      await runKanbanAll(state);
      break;
    case 'conflict':
      await runConflict(state);
      break;
    case 'csv-import':
      await runCsvImport(state);
      break;
    default:
      throw new Error(`未知のシナリオ ${scenario}`);
  }

  // ---- 報告 ----
  const result: Record<
    string,
    Stats & { statuses: Record<string, number>; bytesMax: number; busy503: number; judge?: string }
  > = {};
  const rows: string[] = [];
  let anyNg = false;
  rows.push(
    '操作                               件数 誤り  503   min   p50   p90   p95   p99   max  目標        判定',
  );
  for (const [name, s] of [...series.entries()].sort()) {
    const tg = TARGETS[name];
    // p95 で判定する操作は、失敗（503 を含む）を「目標を超えた値」として入れた集合で p95 を求める（4.4.2・4.4.3）
    const st = summarize(tg !== undefined && tg.stat === 'p95' ? s.all : s.durations, s.errors);
    let judge: string | undefined;
    if (tg !== undefined) {
      const v = tg.stat === 'p95' ? st.p95 : st.max;
      // p95 で判定する操作：p95（失敗は目標超過として含む）が目標以内でも、503 以外の誤り（409・その他の 4xx・5xx・通信の失敗）が
      // 1 件でもあれば NG（終了コード 1。RVG-002・テスト計画書 4.4.3）。503 だけなら p95 の判定に従い、件数を表示する
      const otherErrors = s.errors - s.busy503;
      judge =
        tg.stat === 'p95'
          ? otherErrors > 0
            ? `NG（503 以外の誤り ${otherErrors} 件）`
            : v <= tg.limitMs
              ? s.busy503 > 0
                ? 'OK（503 あり）'
                : 'OK'
              : 'NG'
          : s.errors > 0
            ? 'NG（誤りあり）'
            : v <= tg.limitMs
              ? 'OK'
              : 'NG';
    }
    if (judge?.startsWith('NG')) anyNg = true;
    const bytesMax = s.bytes.length === 0 ? 0 : Math.max(...s.bytes);
    result[name] = {
      ...st,
      bytesMax,
      busy503: s.busy503,
      statuses: s.statuses,
      ...(judge === undefined ? {} : { judge }),
    };
    rows.push(
      `${name.padEnd(34)} ${String(st.count).padStart(4)} ${String(st.errors).padStart(4)} ${String(s.busy503).padStart(4)} ${fmt(st.min).padStart(5)} ${fmt(st.p50).padStart(5)} ${fmt(st.p90).padStart(5)} ${fmt(st.p95).padStart(5)} ${fmt(st.p99).padStart(5)} ${fmt(st.max).padStart(5)}  ${
        tg === undefined ? '-'.padEnd(10) : `${tg.stat} ≤${tg.limitMs}`.padEnd(10)
      }  ${judge ?? '-'}`,
    );
    if (s.errors > 0) rows.push(`    HTTP の内訳：${JSON.stringify(s.statuses)}`);
  }
  process.stdout.write(`単位 ms（応答の本文を受け取り終えるまで）\n${rows.join('\n')}\n`);
  if (smoke)
    process.stdout.write('（smoke は動作確認です。件数が少ないため p95 に意味はありません）\n');

  mkdirSync(OUTPUT_DIR, { recursive: true });
  const file = resolve(OUTPUT_DIR, `${t0.toISOString().replace(/[:.]/g, '-')}-${LABEL}.json`);
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        startedAt: t0.toISOString(),
        scenario,
        label: LABEL,
        target: ORIGIN,
        vus: VUS,
        iterations: ITERATIONS,
        thinkMs: THINK_MS,
        dataCounts: state.counts,
        note: '応答時間（API）。ブラウザの描画を含まない。localhost の予備測定は合否に使わない',
        ...(conflictVerdict === null ? {} : { conflict: conflictVerdict }),
        profile: PROFILE ?? null,
        ramp: { stepMs: RAMP_STEP_MS, jitterMs: START_JITTER_MS, warmupMs: WARMUP_MS },
        warmup: Object.fromEntries(
          [...warmSeries.entries()].sort().map(([n, w]) => [
            n,
            {
              ...summarize(TARGETS[n]?.stat === 'p95' ? w.all : w.durations, w.errors),
              busy503: w.busy503,
            },
          ]),
        ),
        results: result,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  process.stdout.write(`結果：${file}\n`);
  const cv = conflictVerdict;
  if (cv !== null && (cv.lost > 0 || cv.other > 0)) anyNg = true;
  if (anyNg) {
    process.stdout.write('判定：NG あり（終了コード 1）\n');
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  process.stderr.write(
    `perf:load に失敗しました：${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
