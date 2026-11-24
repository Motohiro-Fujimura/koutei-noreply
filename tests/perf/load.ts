/**
 * 負荷生成・計測（NFR-001〜004 の予備測定。テスト計画書 10.2・TC-301〜304）。Node 標準の fetch だけで動く（依存の追加なし）。
 *
 *   pnpm perf:load --scenario=smoke                  動作確認（2 人・各 2 回。数秒）
 *   pnpm perf:load --scenario=mixed --vus=20 --iterations=100   NFR-001・002（画面 4 種・更新 3 種を 20 名同時で各 100 回）
 *   pnpm perf:load --scenario=read|write|sync        一部だけ
 *   pnpm perf:load --scenario=csv-export             NFR-003 出力（5,000 行・20,000 行を各 3 回）
 *   pnpm perf:load --scenario=csv-import             NFR-003 取り込み（5,000 行を 3 回。管理者。データが増えるので終わったら再投入）
 *   pnpm perf:load --scenario=stress --vus=40        想定ピークの 2 倍（mixed を人数だけ変えて実行する別名）
 *
 * 主なオプション：--base-url（既定 http://127.0.0.1:3200）／--vus（既定 20）／--iterations（1 種類あたりの総回数。既定 100）
 *   --think-ms（1 回ごとの待ち時間の平均。既定 1000。0.5〜1.5 倍で揺らす）／--sync-interval-ms（既定 20000）／--label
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
  FORBIDDEN_PORTS,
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
const THINK_MS = Number(argOf('think-ms') ?? (smoke ? 100 : 1000));
const SYNC_INTERVAL_MS = Number(argOf('sync-interval-ms') ?? 20_000);
const LABEL = argOf('label') ?? scenario;
// 出力のファイル名に入るので、文字を制限する（パスを含められないように。SECT-008）
if (!/^[A-Za-z0-9_-]{1,40}$/.test(LABEL)) {
  throw new Error('--label は英数字・_・- の 1〜40 文字にしてください');
}
const RNG_SEED = Number(argOf('seed') ?? 7);

// ---- 送信先の安全弁 ----
const target = new URL(baseUrl);
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
if (!LOOPBACK.has(target.hostname) && argOf('allow-remote') !== target.hostname) {
  throw new Error(
    `送信先 ${target.hostname} は手元の検証環境ではありません。stg などへの正式測定は --allow-remote=${target.hostname} を付け、` +
      '環境の管理者の許可を得てから実行してください（本番には使わない）',
  );
}
if (FORBIDDEN_PORTS.includes(Number(target.port))) {
  throw new Error(`ポート ${target.port} は開発・E2E 用です。負荷はかけられません`);
}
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
      res = await fetch(url, { method, headers, ...(body === undefined ? {} : { body }) });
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
      // 同じ区間のコードは再利用できない。直前の区間より後になるまで待つ
      const secret = Buffer.from(totpSecretHex, 'hex');
      for (;;) {
        const step = Math.floor(Date.now() / 30_000);
        if (step > lastTotpStep) {
          lastTotpStep = step;
          const v = await this.call('POST', '/auth/mfa/verify', {
            body: { code: totpCodeForStep(secret, step) },
          });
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
  durations: number[];
  errors: number;
  statuses: Record<string, number>;
  bytes: number[];
}
const series = new Map<string, Series>();
function record(name: string, r: Res, okStatuses: readonly number[] = [200, 201, 204]): void {
  let s = series.get(name);
  if (s === undefined) {
    s = { durations: [], errors: 0, statuses: {}, bytes: [] };
    series.set(name, s);
  }
  s.statuses[String(r.status)] = (s.statuses[String(r.status)] ?? 0) + 1;
  if (okStatuses.includes(r.status)) {
    s.durations.push(r.ms);
    s.bytes.push(r.bytes);
  } else {
    s.errors++;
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
  stopSync: { stopped: boolean },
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

async function runConcurrent(
  state: PerfState,
  ops: readonly string[],
  withSync: boolean,
): Promise<void> {
  const stopSync = { stopped: false };
  let open!: () => void;
  const gate = new Promise<void>((r) => {
    open = r;
  });
  // ログインを先に済ませ（回数制限・Argon2 の混雑を計測に入れない）、全員がそろってから開始する
  const vus = Array.from({ length: VUS }, (_, i) => runVu(i, state, ops, withSync, gate, stopSync));
  await sleep(Math.min(30_000, 1500 + VUS * 150));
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
  const health = await fetch(`${baseUrl}/healthz`).catch(() => null);
  if (health === null)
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
    case 'csv-import':
      await runCsvImport(state);
      break;
    default:
      throw new Error(`未知のシナリオ ${scenario}`);
  }

  // ---- 報告 ----
  const result: Record<string, Stats & { statuses: Record<string, number>; judge?: string }> = {};
  const rows: string[] = [];
  rows.push(
    '操作                               件数 誤り   min   p50   p90   p95   p99   max  目標        判定',
  );
  for (const [name, s] of [...series.entries()].sort()) {
    const st = summarize(s.durations, s.errors);
    const tg = TARGETS[name];
    let judge: string | undefined;
    if (tg !== undefined) {
      const v = tg.stat === 'p95' ? st.p95 : st.max;
      judge = s.errors > 0 ? 'NG（誤りあり）' : v <= tg.limitMs ? 'OK' : 'NG';
    }
    result[name] = { ...st, statuses: s.statuses, ...(judge === undefined ? {} : { judge }) };
    rows.push(
      `${name.padEnd(34)} ${String(st.count).padStart(4)} ${String(st.errors).padStart(4)} ${fmt(st.min).padStart(5)} ${fmt(st.p50).padStart(5)} ${fmt(st.p90).padStart(5)} ${fmt(st.p95).padStart(5)} ${fmt(st.p99).padStart(5)} ${fmt(st.max).padStart(5)}  ${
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
        results: result,
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  process.stdout.write(`結果：${file}\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(
    `perf:load に失敗しました：${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
