/**
 * E2E の環境設定（接続先・ポート・鍵）。ここだけで決め、playwright.config・初期化・補助が共有する。
 *
 * 方針（テスト計画書 5.1・11.1 決定 #4）：
 *  - 接続先は E2E 専用 DB（koutei_e2e）だけ。開発 DB（koutei_dev）・試験用 DB（koutei_test）・本番・stg には向けない。
 *  - 既存の apps/api/.env は書き換えない。読むのは DB ロール（app_user・app_owner）のパスワードを借りるためだけで、
 *    DB 名を koutei_e2e に差し替えて使う（値は表示しない）。CI などでは E2E_DATABASE_URL・E2E_MIGRATION_DATABASE_URL で渡せる。
 *  - 認証用の鍵（HMAC・TOTP の暗号鍵）は E2E 専用に乱数で作り、tests/e2e/.env.e2e（git 管理外）に置く。
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const E2E_DIR = resolve(import.meta.dirname, '..');
export const REPO_ROOT = resolve(E2E_DIR, '..', '..');
export const API_DIR = resolve(REPO_ROOT, 'apps', 'api');
export const WEB_DIR = resolve(REPO_ROOT, 'apps', 'web');

/** E2E が使ってよい DB 名（これ以外には接続しない・作らない・消さない）。 */
export const E2E_DB_NAME = 'koutei_e2e';
export const PERF_DB_NAME = 'koutei_perf';
export const ALLOWED_RESET_DB_NAMES: readonly string[] = [E2E_DB_NAME, PERF_DB_NAME];

/** 開発用のサーバー（API 3000・画面 5173）と衝突しないよう、E2E は別のポートを使う。 */
/** ポートの検査：整数・1024〜65535・開発用の 3000・5173 は使わない（RVT7-010）。NaN も通さない。 */
function portFrom(name: string, fallback: number): number {
  const raw = process.env[name];
  const n = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535 || n === 3000 || n === 5173) {
    throw new Error(
      `${name} が使えない値です（${raw}）。1024〜65535 の整数で、開発用の 3000・5173 以外にしてください`,
    );
  }
  return n;
}
export const API_PORT = portFrom('E2E_API_PORT', 3100);
export const WEB_PORT = portFrom('E2E_WEB_PORT', 5273);
/** 127.0.0.1 で統一する（Secure Cookie `__Host-sid` は 127.0.0.1・localhost なら http でも受け付けられる）。 */
export const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
export const API_ORIGIN = `http://127.0.0.1:${API_PORT}`;

export const ENV_FILE = resolve(E2E_DIR, '.env.e2e');
export const STATE_FILE = resolve(E2E_DIR, '.state', 'accounts.json');

/** KEY=VALUE の行を読む（コメント・空行は無視。クォートなし）。ファイルが無ければ空。 */
export function parseEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** URL のホスト名。IPv6 の角かっこ（[::1]）は外す（SECT-010。以前の正規表現は効いていなかった）。 */
export function hostnameOf(url: string): string {
  return new URL(url).hostname.replace(/^\[|\]$/g, '');
}

/**
 * psql に渡す環境変数。**PG で始まる変数はすべて外し**（大文字小文字を問わない）、PGPASSWORD だけを入れる（許可の一覧の方式。SECT-009・SECG-002・RVG-013）。
 * 接続先・認証・TLS を変えうる変数（PGHOST・PGHOSTADDR・PGPORT・PGSERVICE・PGREQUIREAUTH・PGSSLNEGOTIATION など。libpq が今後足すものを含む）が
 * 呼び出し元の環境から入らないようにする。接続先は -h・-p で明示したものだけ。
 */
export function psqlEnv(
  base: NodeJS.ProcessEnv,
  password: string,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(base)) if (!k.toUpperCase().startsWith('PG')) out[k] = v;
  out['PGPASSWORD'] = password;
  return out;
}

export function dbNameOf(url: string): string {
  return new URL(url).pathname.replace(/^\//, '');
}

/** 接続先の DB 名が E2E 専用であることを確かめる。違えば例外（開発 DB などを誤って使わないための安全弁）。 */
/** 接続先のホストがこの PC（ループバック）か。それ以外は明示の許可（--allow-remote-db・E2E_ALLOW_REMOTE_DB=1）が要る（SECT-002）。 */
export function assertLocalHost(url: string): void {
  const host = hostnameOf(url);
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  const allowed =
    process.argv.includes('--allow-remote-db') || process.env['E2E_ALLOW_REMOTE_DB'] === '1';
  if (!local && !allowed) {
    throw new Error(
      `接続先のホストがこの PC ではありません（${host}）。別のホストの DB を作り直さないよう止めました。` +
        '意図した接続先なら --allow-remote-db（または E2E_ALLOW_REMOTE_DB=1）を付けてください',
    );
  }
}

export function assertE2eDatabase(url: string, allowed: readonly string[] = [E2E_DB_NAME]): void {
  assertLocalHost(url);
  const name = dbNameOf(url);
  if (!allowed.includes(name)) {
    throw new Error(`E2E 専用ではないデータベースには接続できません（${name}）`);
  }
}

function withDbName(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  // 接続文字列のクエリで接続先を上書きされないようにする
  u.search = '';
  return u.toString();
}

export interface E2eDatabaseUrls {
  /** 実行時のアプリ（app_user）。 */
  appUrl: string;
  /** マイグレーション・初期データ・状態の操作（app_owner）。 */
  ownerUrl: string;
}

/**
 * E2E 用の接続先。E2E_DATABASE_URL・E2E_MIGRATION_DATABASE_URL があればそれ、
 * 無ければ apps/api/.env の DATABASE_URL・MIGRATION_DATABASE_URL の DB 名だけを差し替える。
 */
export function e2eDatabaseUrls(dbName: string = E2E_DB_NAME): E2eDatabaseUrls {
  const apiEnv = parseEnvFile(resolve(API_DIR, '.env'));
  const appBase = process.env['E2E_DATABASE_URL'] ?? apiEnv['DATABASE_URL'];
  const ownerBase = process.env['E2E_MIGRATION_DATABASE_URL'] ?? apiEnv['MIGRATION_DATABASE_URL'];
  if (!appBase || !ownerBase) {
    throw new Error(
      'DB の接続情報がありません。apps/api/.env（scripts/db-setup-dev.ps1 が作る）か、' +
        '環境変数 E2E_DATABASE_URL・E2E_MIGRATION_DATABASE_URL が必要です',
    );
  }
  const urls = { appUrl: withDbName(appBase, dbName), ownerUrl: withDbName(ownerBase, dbName) };
  assertE2eDatabase(urls.appUrl, [dbName]);
  assertE2eDatabase(urls.ownerUrl, [dbName]);
  return urls;
}

/** 認証用の鍵（.env.e2e）。無ければ空（初期化スクリプトが作る）。 */
export function e2eKeyEnv(): Record<string, string> {
  return parseEnvFile(ENV_FILE);
}

/** API のサーバープロセスに渡す環境変数。 */
export function apiServerEnv(): Record<string, string> {
  const keys = e2eKeyEnv();
  if (!keys['LOGIN_KEY_HMAC_KEY']) {
    throw new Error('tests/e2e/.env.e2e がありません。先に `pnpm e2e:setup` を実行してください');
  }
  const { appUrl } = e2eDatabaseUrls();
  return {
    ...keys,
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    PORT: String(API_PORT),
    LOG_LEVEL: 'warn',
    DATABASE_URL: appUrl,
    BUILD_ID: 'e2e',
  };
}
