// スモークテストの判定（純粋な関数。ネットワークに触れない。単体試験は infra/cdk/test/smoke.test.ts）。
// smoke.mjs が、テスト用リスナー（8443）から取得した応答をこの関数で判定する。

/** `<meta name="build-id" content="…">` の値。無ければ null。属性の順序・引用符の違いを許す。 */
export function extractBuildIdMeta(html) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const name = /\bname\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (name !== 'build-id') continue;
    return /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1] ?? null;
  }
  return null;
}

/** `<script … src="/assets/….js">` のパス（同一オリジンの /assets/ の下だけ）。 */
export function extractScriptPaths(html) {
  const out = [];
  for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
    const src = /\bsrc\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (src?.startsWith('/assets/')) out.push(src);
  }
  return out;
}

/**
 * 画面（index.html）の検査。期待するビルド ID と、meta の値・埋め込みの値（`__BUILD_ID__`。JS の中の文字列）の両方が一致すること。
 * @param {{ status: number, headers: Record<string,string>, body: string }} index
 * @param {string[]} scriptBodies index.html が読み込む JS の本文
 * @param {string} expectedBuildId
 * @returns {string[]} 問題の一覧（空なら合格）
 */
export function checkIndex(index, scriptBodies, expectedBuildId) {
  const problems = [];
  if (index.status !== 200) problems.push(`index.html の応答が ${index.status}（200 が必要）`);
  if (!/text\/html/i.test(index.headers['content-type'] ?? ''))
    problems.push('index.html の Content-Type が HTML ではない');
  if (!/no-cache/i.test(index.headers['cache-control'] ?? ''))
    problems.push('index.html の Cache-Control に no-cache がない');
  if (
    !index.headers['content-security-policy'] &&
    !index.headers['content-security-policy-report-only']
  )
    problems.push('index.html に Content-Security-Policy がない');
  if (index.headers['x-content-type-options'] !== 'nosniff')
    problems.push('index.html に X-Content-Type-Options: nosniff がない');
  const meta = extractBuildIdMeta(index.body);
  if (meta === null) problems.push('index.html に <meta name="build-id"> がない');
  else if (meta !== expectedBuildId) problems.push('meta の build-id が期待する値と違う');
  // 埋め込みの文字列は、ビルドの出力で "…"・'…'・`…` のどれかになる（Vite は定数をテンプレートリテラルにすることがある）。
  // 引用符を含めて照合するので、長い別の ID の一部とは一致しない
  const needles = ['"', "'", '`'].map((q) => q + expectedBuildId + q);
  if (scriptBodies.length === 0) problems.push('index.html に /assets/ の script がない');
  else if (!scriptBodies.some((b) => needles.some((n) => b.includes(n))))
    problems.push('画面の JS に埋め込まれたビルド ID が期待する値と違う（__BUILD_ID__）');
  return problems;
}

/** /healthz：200 と {"status":"ok"}。 */
export function checkHealth(res) {
  if (res.status !== 200) return [`/healthz の応答が ${res.status}（200 が必要）`];
  try {
    return JSON.parse(res.body)?.status === 'ok' ? [] : ['/healthz の本文が status:ok ではない'];
  } catch {
    return ['/healthz の本文が JSON ではない'];
  }
}

/** 認証なしの /api/v1/sync は 401（API が配信されており、認証が効いている）。 */
export function checkSyncRequiresAuth(res) {
  return res.status === 401 ? [] : [`認証なしの /api/v1/sync の応答が ${res.status}（401 が必要）`];
}

/** SMOKE_BASE_URL の検査：https で、ホスト名があり、パス・認証情報を含まない。 */
export function parseBaseUrl(value) {
  let u;
  try {
    u = new URL(value);
  } catch {
    return { error: 'SMOKE_BASE_URL が URL ではない' };
  }
  if (u.protocol !== 'https:') return { error: 'SMOKE_BASE_URL は https だけ' };
  if (u.username || u.password) return { error: 'SMOKE_BASE_URL に認証情報を含めない' };
  if (u.pathname !== '/' || u.search || u.hash) return { error: 'SMOKE_BASE_URL にパスを含めない' };
  return { origin: u.origin };
}
