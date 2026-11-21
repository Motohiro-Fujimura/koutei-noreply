// スモークテスト（ECS の一時タスク `smoke`。CDK が作る Step Functions が起動する。ADR-006・010 追記案）。
// ALB のテスト用リスナー（8443）で、新しい版が切り替えの前に正しく動いているかを確かめる。秘密・認証情報は使わない。
//   (1) /healthz が 200（DB に接続できる）
//   (2) index.html の <meta name="build-id"> と、画面の JS に埋め込まれたビルド ID が、期待する値（BUILD_ID）と一致
//   (3) 認証なしの /api/v1/sync が 401（API が配信されている）
// 注意：/api/v1/sync の応答の buildId（サーバー側のビルド ID）は、認証が要るためこのタスクでは比べられない
//   （認証なしでサーバーのビルド ID を返す経路を設けていない）。サーバー側の取り違えは、タスク定義の BUILD_ID
//   （appBuildId）と CDK の検査で担保する。
// 終了コード：0 合格、1 不合格、2 設定の誤り。
import {
  checkHealth,
  checkIndex,
  checkSyncRequiresAuth,
  extractScriptPaths,
  parseBaseUrl,
} from './smoke-lib.mjs';

const expected = process.env.BUILD_ID ?? '';
const base = parseBaseUrl(process.env.SMOKE_BASE_URL ?? '');
if ('error' in base || !/^[A-Za-z0-9._-]{1,64}$/.test(expected)) {
  process.stderr.write(`smoke: 設定が正しくありません：${base.error ?? 'BUILD_ID'}\n`);
  process.exit(2);
}

const TIMEOUT_MS = 10_000;
const ATTEMPTS = 12; // 新しいタスクの起動・登録の待ち（5秒 × 12 = 最大 1分）
const WAIT_MS = 5_000;

async function get(path) {
  const res = await fetch(`${base.origin}${path}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': 'koutei-smoke/1' },
  });
  const headers = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  return { status: res.status, headers, body: await res.text() };
}

async function runOnce() {
  const problems = [];
  const health = await get('/healthz');
  problems.push(...checkHealth(health));
  const index = await get('/');
  const scripts = [];
  for (const p of extractScriptPaths(index.body).slice(0, 8)) {
    const r = await get(p);
    if (r.status === 200) scripts.push(r.body);
    else problems.push(`${p} の応答が ${r.status}`);
  }
  problems.push(...checkIndex(index, scripts, expected));
  problems.push(...checkSyncRequiresAuth(await get('/api/v1/sync?since=0')));
  return problems;
}

let last = ['未実行'];
for (let i = 1; i <= ATTEMPTS; i += 1) {
  try {
    last = await runOnce();
  } catch (err) {
    last = [`通信に失敗：${err instanceof Error ? err.name : 'error'}`];
  }
  if (last.length === 0) {
    process.stdout.write(`smoke: 合格（build-id=${expected}）\n`);
    process.exit(0);
  }
  process.stderr.write(`smoke: ${i}/${ATTEMPTS} 回目の不合格：${last.join(' / ')}\n`);
  if (i < ATTEMPTS) await new Promise((r) => setTimeout(r, WAIT_MS));
}
process.stderr.write('smoke: 不合格（切り替えに進まない）\n');
process.exit(1);
