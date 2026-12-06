// 予備診断（ST-03）の ZAP 起動の補助。ZAP を daemon で起動し、Cookie・CSRF・Origin を API 経由で Replacer に入れて（YAML に秘密を書かない）、
// 計画（AF の YAML）を実行し、全履歴（HAR）と対象のホスト・URL の一覧を .diag-out/ に出す。
// 使い方（リポジトリの最上位で）：node tests/security/zap-prelim-run.mjs <member|viewer> <計画のファイル名（.diag-out/ の中）> [最大待ち分]
// 前提：koutei_perf につないだ API が 127.0.0.1:3300 で起動済み。ZAP のイメージは ZAP_IMAGE（ダイジェスト指定）。出力は .diag-out/（.gitignore 済み。終わったら消す）。
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const [role, planFile, maxMinArg] = process.argv.slice(2);
const IMAGE = process.env.ZAP_IMAGE;
if (!['member', 'viewer'].includes(role) || !planFile || !IMAGE)
  throw new Error('usage: <member|viewer> <plan> ; ZAP_IMAGE required');
const OUT = resolve('.diag-out');
const HOST_BASE = 'http://127.0.0.1:3300'; // ホストから見た API（ログイン用）
const TARGET = 'http://host.docker.internal:3300'; // ZAP のコンテナから見た同じ API
const maxMin = Number(maxMinArg ?? 75);
const KEY = randomBytes(16).toString('hex');
const NAME = `zap-prelim-${role}`;

// 1. 診断用のアカウントでログイン（ホストから。値は表示しない）
const st = JSON.parse(readFileSync('tests/perf/.state/perf.json', 'utf8'));
const loginId = role === 'member' ? st.members[0] : st.viewers[0];
const r = await fetch(`${HOST_BASE}/api/v1/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: HOST_BASE },
  body: JSON.stringify({ loginId, password: st.password }),
});
const body = await r.json();
if (r.status !== 200 || body.state !== 'ok') throw new Error(`login failed: ${r.status}`);
const cookie = r.headers
  .getSetCookie()
  .map((c) => c.split(';')[0])
  .join('; ');
const csrf = body.csrfToken;

// 2. ZAP を daemon で起動（API は 127.0.0.1:8090 だけに公開）
spawnSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
execFileSync(
  'docker',
  [
    'run',
    '-d',
    '--name',
    NAME,
    '-p',
    '127.0.0.1:8090:8090',
    '-e',
    `ZAP_TARGET=${TARGET}`,
    '-e',
    `ZAP_ROLE=${role}`,
    '-v',
    `${OUT}:/zap/wrk`,
    IMAGE,
    'zap.sh',
    '-daemon',
    '-host',
    '0.0.0.0',
    '-port',
    '8090',
    '-config',
    `api.key=${KEY}`,
    '-config',
    'api.addrs.addr.name=.*',
    '-config',
    'api.addrs.addr.regex=true',
  ],
  { env: { ...process.env, MSYS_NO_PATHCONV: '1' } },
);
const api = async (path, params = {}, raw = false) => {
  const u = new URL(`http://127.0.0.1:8090${path}`);
  for (const [k, v] of Object.entries({ ...params, apikey: KEY })) u.searchParams.set(k, v);
  const x = await fetch(u);
  return raw ? x.text() : x.json();
};
for (let i = 0; i < 90; i++) {
  try {
    await api('/JSON/core/view/version');
    break;
  } catch {
    await new Promise((s) => setTimeout(s, 2000));
  }
}

// 3. Replacer（全発信元）
const rules = [
  ['cookie', 'Cookie', cookie],
  ['csrf', 'X-CSRF-Token', csrf],
  ['origin', 'Origin', TARGET],
];
for (const [d, h, v] of rules) {
  await api('/JSON/replacer/action/addRule/', {
    description: `prelim-${d}`,
    enabled: 'true',
    matchType: 'REQ_HEADER',
    matchRegex: 'false',
    matchString: h,
    replacement: v,
  });
}

// 4. 計画の実行と待ち
const run = await api('/JSON/automation/action/runPlan/', { filePath: `/zap/wrk/${planFile}` });
const planId = run.planId;
const t0 = Date.now();
let info;
for (;;) {
  await new Promise((s) => setTimeout(s, 15000));
  info = await api('/JSON/automation/view/planProgress/', { planId });
  if (info.finished && info.finished !== '') break;
  if ((Date.now() - t0) / 60000 > maxMin) {
    console.log('timeout waiting');
    break;
  }
}
writeFileSync(
  `${OUT}/progress-${role}-${planFile.replace(/\.yaml$/, '')}.json`,
  JSON.stringify(info, null, 1),
);

// 5. 全履歴（HAR。大きいので 1500 件ずつ）・ホスト・件数（秘密を含むため .diag-out/ だけに置く）
const tag = `${role}-${planFile.replace(/\.yaml$/, '')}`;
const n = Number((await api('/JSON/core/view/numberOfMessages')).numberOfMessages);
const entries = [];
for (let s = 0; s < n; s += 1500)
  entries.push(
    ...JSON.parse(await api('/OTHER/core/other/messagesHar/', { start: s, count: 1500 }, true)).log
      .entries,
  );
writeFileSync(`${OUT}/fullhistory-${tag}.har`, JSON.stringify({ log: { entries } }));
writeFileSync(`${OUT}/hosts-${tag}.json`, JSON.stringify(await api('/JSON/core/view/hosts')));
writeFileSync(
  `${OUT}/count-${tag}.json`,
  JSON.stringify({ numberOfMessages: n, fetched: entries.length }),
);
console.log(
  'finished',
  info.finished,
  'steps',
  JSON.stringify((info.info ?? []).length),
  'warnings',
  (info.warn ?? []).length,
  'errors',
  (info.error ?? []).length,
);
execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' });
