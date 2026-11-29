/**
 * 負荷・性能試験の共通部品（接続先の安全弁・決定的な乱数・統計・TOTP）。
 *
 * 方針（テスト計画書 5.2・10.2・11.1 決定 #10）：
 *  - データは負荷用 DB（koutei_perf）だけに入れる。それ以外の DB 名は例外にする（assertPerfDatabase）。
 *  - 認証用の鍵は tests/perf/.env.perf（git 管理外。投入スクリプトが乱数で作る）。E2E の鍵・DB には触れない。
 *  - DB ロールのパスワードは apps/api/.env から借りるだけ（tests/e2e/support/env.ts を再利用。値は表示しない）。
 */
import { createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { PERF_DB_NAME, e2eDatabaseUrls, dbNameOf, parseEnvFile } from '../e2e/support/env.js';

export { PERF_DB_NAME, parseEnvFile };

export const PERF_DIR = import.meta.dirname;
export const ENV_FILE = resolve(PERF_DIR, '.env.perf');
export const STATE_FILE = resolve(PERF_DIR, '.state', 'perf.json');
export const OUTPUT_DIR = resolve(PERF_DIR, '.output');

/** 負荷用のサーバーの既定のポート。E2E（API 3100・画面 5273）・開発（3000・5173）とは別。 */
export const PERF_API_PORT = ((): number => {
  const raw = process.env['PERF_API_PORT'];
  const n = raw === undefined || raw === '' ? 3200 : Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    throw new Error(`PERF_API_PORT が使えない値です（${raw}）。1024〜65535 の整数にしてください`);
  }
  return n;
})();
export const FORBIDDEN_PORTS: readonly number[] = [3000, 3100, 5173, 5273];

/** 接続先の DB 名が koutei_perf でなければ例外（開発 DB・E2E 用 DB・本番・stg を誤って使わないための安全弁）。 */
export function assertPerfDatabase(url: string): void {
  const name = dbNameOf(url);
  if (name !== PERF_DB_NAME) {
    throw new Error(`負荷用ではないデータベースには接続できません（${name}）`);
  }
}

export function perfDatabaseUrls(): { appUrl: string; ownerUrl: string } {
  const urls = e2eDatabaseUrls(PERF_DB_NAME);
  assertPerfDatabase(urls.appUrl);
  assertPerfDatabase(urls.ownerUrl);
  return urls;
}

/** FQDN の許可の一覧（tests/perf/preflight.sh の fqdn_re と同じ。SEC-197）。正規化した後の文字列に使う。 */
export const FQDN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * 前後の空白・タブ・CR だけを除き、小文字にし、末尾の . を 1 つだけ除く（preflight.sh の norm と同じ）。
 * 途中の空白は除かない（残るので、FQDN の許可の一覧に合わず拒否される）。
 */
export function normalizeFqdn(h: string): string {
  return h
    .replace(/^[ \t\r]+|[ \t\r]+$/g, '')
    .toLowerCase()
    .replace(/\.$/, '');
}

/**
 * 負荷の道具の fetch（SEC-198）。3xx を追わない（redirect: 'manual'）。送信先の安全弁を通った宛先から別の宛先へ、
 * 転送で負荷が飛ぶのを防ぐ。3xx の応答はそのまま返り、呼び出し側が誤りとして数える（成功は 200・201・204 のみ）。
 */
export function perfFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  return fetch(input, { ...init, redirect: 'manual' });
}

/**
 * 負荷の送信先の安全弁（load.ts・render.ts 共通。SECG-004）。
 *  - ループバック（127.0.0.1・localhost・[::1]）は通す。
 *  - それ以外は ①--allow-remote=<同じホスト名> が要り、②ホスト名が stg・staging・perf・test を表す（区切りの前後で一致）こと、
 *    ③本番を表す名前（prod・production・infra の仮の本番ドメイン）や、環境変数 PERF_DENY_HOSTS（カンマ区切りの FQDN。
 *    本番の FQDN が決まったら設定）に当たらないこと。本番の FQDN が stg の名前を含まない限り、--allow-remote に本番を渡しても止まる。
 *  - ループバック以外は PERF_DENY_HOSTS（有効な要素 1 件以上）・STG_FQDN の設定が必須で、宛先は STG_FQDN と一致すること（SEC-189）。
 *  - 3000・3100・5173・5273 のポートは拒否（開発・E2E 用）。
 */
export function assertSafeTarget(target: URL, allowRemote: string | undefined): void {
  const host = target.hostname;
  if (FORBIDDEN_PORTS.includes(Number(target.port))) {
    throw new Error(`ポート ${target.port} は開発・E2E 用です。負荷はかけられません`);
  }
  if (['127.0.0.1', 'localhost', '[::1]'].includes(host)) return;
  // ループバック以外は、本番の拒否の一覧（PERF_DENY_HOSTS）と stg の FQDN（STG_FQDN）が設定済みでなければ通さない（SEC-189・AR-03・AR-04）
  const hostN = normalizeFqdn(host);
  const deniedEnv = (process.env['PERF_DENY_HOSTS'] ?? '')
    .split(',')
    .map(normalizeFqdn)
    .filter((h) => h !== '');
  if (deniedEnv.length === 0) {
    throw new Error(
      '本番の FQDN が未設定のため、ループバック以外へは負荷をかけられません（PERF_DENY_HOSTS に有効な要素がありません）',
    );
  }
  // 拒否の一覧の各要素は、ホスト名の形で、仮の値でないこと（preflight.sh と同じ規則。SEC-203。値は表示しない）
  for (const h of deniedEnv) {
    if (/[<>]|example|invalid|localhost/.test(h)) {
      throw new Error('PERF_DENY_HOSTS に仮の値があります。本番の FQDN だけを入れてください');
    }
    if (!FQDN_RE.test(h)) {
      throw new Error(
        'PERF_DENY_HOSTS に、ホスト名として正しくない要素があります（英数字・ハイフン・ドットだけ）',
      );
    }
  }
  const stgRaw = (process.env['STG_FQDN'] ?? '').trim();
  if (stgRaw === '') {
    throw new Error('STG_FQDN が未設定のため、ループバック以外へは負荷をかけられません');
  }
  const stg = normalizeFqdn(stgRaw);
  if (!FQDN_RE.test(stg)) {
    throw new Error('STG_FQDN はホスト名だけにしてください（英数字・ハイフン・ドット）');
  }
  if (!FQDN_RE.test(hostN)) {
    throw new Error(`送信先 ${host} はホスト名として使えない形です`);
  }
  if (hostN !== stg) {
    throw new Error(`送信先 ${host} は STG_FQDN と一致しないため、負荷はかけられません`);
  }
  const denied = ['koutei.example.invalid', ...deniedEnv];
  if (denied.includes(hostN) || /(^|[.-])(prod|production)([.-]|$)/i.test(hostN)) {
    throw new Error(
      `送信先 ${host} は本番を表す名前です。負荷はかけられません（本番には使わない）`,
    );
  }
  if (allowRemote === undefined || normalizeFqdn(allowRemote) !== hostN) {
    throw new Error(
      `送信先 ${host} は手元の検証環境ではありません。stg などへの正式測定は --allow-remote=${host} を付け、` +
        '環境の管理者の許可を得てから実行してください（本番には使わない）',
    );
  }
  if (!/(^|[.-])(stg|staging|perf|test)([.-]|$)/i.test(host)) {
    throw new Error(
      `送信先 ${host} は stg・staging・perf・test を表す名前ではないため、本番の可能性があるものとして止めました。stg の FQDN には stg を含めてください`,
    );
  }
}

// ---- 決定的な乱数（mulberry32）。同じ種なら同じデータになる ----

export interface Rng {
  /** [0, 1) */
  next(): number;
  /** [min, max]（整数） */
  int(min: number, max: number): number;
  pick<T>(items: readonly T[]): T;
  /** 重み付きの選択（weights は items と同じ長さ） */
  weighted<T>(items: readonly T[], weights: readonly number[]): T;
}

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (items) => items[Math.floor(next() * items.length)] as never,
    weighted: (items, weights) => {
      const total = weights.reduce((s, w) => s + w, 0);
      let r = next() * total;
      for (let i = 0; i < items.length; i++) {
        r -= weights[i] ?? 0;
        if (r < 0) return items[i] as never;
      }
      return items[items.length - 1] as never;
    },
  };
}

/** 種から決定的な UUID（v4 の形）を作る。再投入しても同じ ID になる（結果の比較・手順書の再現のため）。 */
export function createUuidFactory(seed: number): () => string {
  const rng = createRng(seed);
  return () => {
    const h = (n: number): string =>
      Array.from({ length: n }, () => Math.floor(rng.next() * 16).toString(16)).join('');
    return `${h(8)}-${h(4)}-4${h(3)}-${'89ab'[Math.floor(rng.next() * 4)]}${h(3)}-${h(12)}`;
  };
}

// ---- 統計 ----

export interface Stats {
  count: number;
  errors: number;
  min: number;
  mean: number;
  p50: number;
  p90: number;
  p95: number;
  p99: number;
  max: number;
}

/** 最近順位法（nearest-rank）のパーセンタイル。 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] as number;
}

export function summarize(durationsMs: readonly number[], errors: number): Stats {
  const s = [...durationsMs].sort((x, y) => x - y);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    count: s.length,
    errors,
    min: s[0] ?? Number.NaN,
    mean: s.length === 0 ? Number.NaN : sum / s.length,
    p50: percentile(s, 50),
    p90: percentile(s, 90),
    p95: percentile(s, 95),
    p99: percentile(s, 99),
    max: s[s.length - 1] ?? Number.NaN,
  };
}

// ---- TOTP（RFC 6238。SHA-1・30秒・6桁。API の仕様と同じ） ----

export function totpCodeForStep(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const binary =
    (((mac[offset] ?? 0) & 0x7f) << 24) |
    (((mac[offset + 1] ?? 0) & 0xff) << 16) |
    (((mac[offset + 2] ?? 0) & 0xff) << 8) |
    ((mac[offset + 3] ?? 0) & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

// ---- 投入結果（tests/perf/.state/perf.json。git 管理外） ----

export interface PerfState {
  createdAt: string;
  seed: number;
  counts: Record<string, number>;
  /** 試験用の共通パスワード（乱数。本物ではない）。 */
  password: string;
  admin: { loginId: string; totpSecretHex: string };
  /** 負荷をかける利用者（担当者）。 */
  members: string[];
  viewers: string[];
  projects: {
    /** NFR-001 の一覧用（1,000 件）・かんばん用（500 件）・ガント用（300 件）。 */
    list: { id: string; name: string; tasks: number };
    kanban: { id: string; name: string; tasks: number };
    gantt: { id: string; name: string; tasks: number };
  };
  /** NFR-003 の出力用：合計がちょうど 5,000 件になるプロジェクトの ID（admin で出力する）。 */
  csv5000ProjectIds: string[];
  statusIds: string[];
}

export async function loadPerfState(): Promise<PerfState> {
  const { readFile } = await import('node:fs/promises');
  try {
    return JSON.parse(await readFile(STATE_FILE, 'utf8')) as PerfState;
  } catch {
    throw new Error('投入結果がありません。先に `pnpm perf:seed` を実行してください');
  }
}
