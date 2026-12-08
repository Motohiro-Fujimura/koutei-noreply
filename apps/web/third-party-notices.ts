import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { devUrlPath, staticTextMiddleware } from './dev-static-text.js';

/**
 * 第三者ライセンス表記の自動生成（実装メモ 5.12・5.12.1）。
 * ビルドに入った（Rollup のモジュールグラフにある）node_modules のパッケージを集め、名前・版・ライセンス識別子・
 * ライセンス全文（と NOTICE）を一つのテキストにして `dist/third-party-notices.txt` に出す。
 * devDependencies やビルド用の道具は、画面の配信物（バンドル）に入らないので載らない。
 * 許可リスト以外・ライセンス不明・特定できないパッケージが一つでもあれば、ビルドを止める。
 * 同じ lockfile から同じ出力になるよう、並びは名前・版の順で固定し、日時や絶対パスは書かない。
 */

/** 許可するライセンス識別子（SPDX）。ここへの追加は、発注者の判断を得てから行う。 */
export const ALLOWED_LICENSES: readonly string[] = [
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'BlueOak-1.0.0',
];

/**
 * ライセンス全文のファイルを同梱していないが、package.json で許可リストのライセンスを宣言しているパッケージ（2026-11-22 時点の 17 件に、2026-12-08 の SVAR 更新（CR-004）で 8 件を足した 25 件）。
 * `名前@版` の完全一致だけを認める（名前の前方一致・名前空間まるごとは認めない）。全文を作り上げることはできないので、
 * 一覧には「全文は同梱されていない」と明記する。
 * 全文のファイルがなく、ここにもないパッケージ、またはここにあるパッケージの版が変わったときは、ビルドを止める。
 * 止まったら、表記の原本を確かめたうえで、この一覧を更新する（発注者の判断を得てから。実装メモ 5.12.1）。
 */
export const LICENSE_TEXT_EXCEPTIONS: readonly string[] = [
  '@svar-ui/comments-locales@2.6.1',
  '@svar-ui/core-locales@2.6.1',
  '@svar-ui/editor-locales@2.6.1',
  '@svar-ui/filter-locales@2.6.1',
  '@svar-ui/grid-data-provider@2.7.5',
  '@svar-ui/grid-locales@2.7.5',
  '@svar-ui/lib-data-provider@1.7.4',
  '@svar-ui/lib-dom@0.11.1',
  '@svar-ui/lib-dom@0.12.1',
  '@svar-ui/lib-dom@0.12.2',
  '@svar-ui/lib-dom@0.14.0',
  '@svar-ui/lib-react@1.2.2',
  '@svar-ui/lib-react@1.3.0',
  '@svar-ui/lib-state@1.10.1',
  '@svar-ui/lib-state@1.9.7',
  '@svar-ui/tasklist-locales@2.6.1',
  '@svar-ui/comments-locales@2.6.3',
  '@svar-ui/core-locales@2.6.3',
  '@svar-ui/filter-locales@2.6.3',
  '@svar-ui/grid-data-provider@2.7.7',
  '@svar-ui/grid-locales@2.7.7',
  '@svar-ui/lib-dom@0.14.2',
  '@svar-ui/lib-react@1.3.1',
  '@svar-ui/tasklist-locales@2.6.3',
  'react-remove-scroll-bar@2.3.8',
];

export function isTextException(
  name: string,
  version: string,
  exceptions: readonly string[] = LICENSE_TEXT_EXCEPTIONS,
): boolean {
  return exceptions.includes(`${name}@${version}`);
}

/** 読むファイルの大きさの上限（LICENSE・NOTICE 一つあたり）。これを超えるものは読まず、問題として報告する。 */
export const MAX_TEXT_FILE_BYTES = 1024 * 1024;

export const NOTICES_FILE_NAME = 'third-party-notices.txt';

export interface PackageEntry {
  name: string;
  version: string;
  /** package.json から読んだライセンスの式。読めないときは undefined */
  license: string | undefined;
  homepage: string | undefined;
  /** リポジトリの URL（package.json の repository） */
  repository: string | undefined;
  /** ライセンス全文のファイル（ファイル名順） */
  licenseTexts: { file: string; text: string }[];
  /** NOTICE のファイル（ファイル名順） */
  noticeTexts: { file: string; text: string }[];
  /** 読まなかった LICENSE・NOTICE のファイル名（リンク先がパッケージの外・大きすぎる・読めない）。あれば問題として報告する */
  skippedFiles?: string[];
}

/** モジュール ID（バンドルに入ったファイルのパス）から、所属するパッケージのフォルダを返す。node_modules の外は null（自前のコード）。 */
export function packageDirFromModuleId(id: string): string | null {
  if (id.startsWith('\0')) return null;
  const clean = (id.split('?')[0] ?? '').replace(/\\/g, '/');
  const marker = '/node_modules/';
  const at = clean.lastIndexOf(marker);
  if (at < 0) return null;
  const rest = clean.slice(at + marker.length).split('/');
  const first = rest[0];
  if (!first) return null;
  if (first.startsWith('@')) {
    const second = rest[1];
    if (!second) return null;
    return `${clean.slice(0, at + marker.length)}${first}/${second}`;
  }
  return `${clean.slice(0, at + marker.length)}${first}`;
}

/** package.json の license（文字列・{type}・古い licenses 配列）を一つの式にする。 */
export function licenseFromPackageJson(pkg: Record<string, unknown>): string | undefined {
  const lic = pkg['license'];
  if (typeof lic === 'string' && lic.trim() !== '') return lic.trim();
  if (lic && typeof lic === 'object') {
    const t = (lic as Record<string, unknown>)['type'];
    if (typeof t === 'string' && t.trim() !== '') return t.trim();
  }
  const list = pkg['licenses'];
  if (Array.isArray(list)) {
    const types = list
      .map((l: unknown) =>
        l && typeof l === 'object' ? (l as Record<string, unknown>)['type'] : undefined,
      )
      .filter((t): t is string => typeof t === 'string' && t.trim() !== '')
      .map((t) => t.trim());
    if (types.length === 1) return types[0];
    if (types.length > 1) return `(${types.join(' OR ')})`;
  }
  return undefined;
}

type LicenseNode =
  { t: 'id'; id: string } | { t: 'with' } | { t: 'and' | 'or'; kids: LicenseNode[] };

/**
 * SPDX のライセンス式を木にする。読めない式は null。
 * 演算子 AND・OR・WITH は大文字だけを演算子として扱う（RV7-024。小文字の and・or は識別子の扱いになり、許可されない）。
 * ライセンスの識別子そのものは、大文字小文字を区別しない。
 */
function parseLicenseExpression(expression: string): LicenseNode | null {
  const tokens = expression.replace(/\(/g, ' ( ').replace(/\)/g, ' ) ').trim().split(/\s+/);
  let pos = 0;
  let ok = true;
  const isOp = (t: string | undefined) => t === 'AND' || t === 'OR' || t === 'WITH';

  const parseAtom = (): LicenseNode => {
    const t = tokens[pos];
    if (t === undefined) {
      ok = false;
      return { t: 'with' };
    }
    if (t === '(') {
      pos++;
      const v = parseOr();
      if (tokens[pos] !== ')') {
        ok = false;
        return v;
      }
      pos++;
      return v;
    }
    if (t === ')' || isOp(t)) {
      ok = false;
      return { t: 'with' };
    }
    pos++;
    if (tokens[pos] === 'WITH') {
      // 例外つきは自動では許可しない
      pos += 2;
      return { t: 'with' };
    }
    return { t: 'id', id: t };
  };
  const parseAnd = (): LicenseNode => {
    const kids = [parseAtom()];
    while (tokens[pos] === 'AND') {
      pos++;
      kids.push(parseAtom());
    }
    return kids.length === 1 ? (kids[0] as LicenseNode) : { t: 'and', kids };
  };
  function parseOr(): LicenseNode {
    const kids = [parseAnd()];
    while (tokens[pos] === 'OR') {
      pos++;
      kids.push(parseAnd());
    }
    return kids.length === 1 ? (kids[0] as LicenseNode) : { t: 'or', kids };
  }

  const tree = parseOr();
  return ok && pos === tokens.length ? tree : null;
}

function isNodeAllowed(node: LicenseNode, allowed: ReadonlySet<string>): boolean {
  if (node.t === 'id') return allowed.has(node.id.toLowerCase());
  if (node.t === 'with') return false;
  return node.t === 'and'
    ? node.kids.every((k) => isNodeAllowed(k, allowed))
    : node.kids.some((k) => isNodeAllowed(k, allowed));
}

function electNode(node: LicenseNode, allowed: ReadonlySet<string>): string | undefined {
  if (node.t === 'id') return allowed.has(node.id.toLowerCase()) ? node.id : undefined;
  if (node.t === 'with') return undefined;
  if (node.t === 'or') {
    // 決まった順（式に書かれた順）で、最初に許可されるものを選ぶ
    for (const k of node.kids) {
      const e = electNode(k, allowed);
      if (e !== undefined) return e;
    }
    return undefined;
  }
  const parts = node.kids.map((k) => electNode(k, allowed));
  return parts.every((p): p is string => p !== undefined) ? parts.join(' AND ') : undefined;
}

const toAllowedSet = (allowlist: readonly string[]) =>
  new Set(allowlist.map((l) => l.toLowerCase()));

/**
 * SPDX のライセンス式が、許可リストだけで満たせるか。
 * OR はどれか一つが許可ならよい（利用者が選べる）。AND は全部が許可でなければならない。WITH（例外つき）・`+`・
 * 読めない式（SEE LICENSE IN …・UNLICENSED など）は許可しない。演算子（AND・OR・WITH）は大文字だけ。
 * 識別子は大文字小文字を区別しない。
 */
export function isLicenseAllowed(
  expression: string | undefined,
  allowlist: readonly string[] = ALLOWED_LICENSES,
): boolean {
  if (expression === undefined || expression.trim() === '') return false;
  const tree = parseLicenseExpression(expression);
  return tree !== null && isNodeAllowed(tree, toAllowedSet(allowlist));
}

/**
 * OR を含む式で、どのライセンスを選んだか（SEC-142 ④）。許可リストにある最初の選択肢（式に書かれた順）を選ぶ。
 * OR を含まない式・許可されない式は undefined。
 */
export function electedLicense(
  expression: string | undefined,
  allowlist: readonly string[] = ALLOWED_LICENSES,
): string | undefined {
  if (expression === undefined || !/(^|[\s()])OR([\s()]|$)/.test(expression)) return undefined;
  const tree = parseLicenseExpression(expression);
  return tree === null ? undefined : electNode(tree, toAllowedSet(allowlist));
}

/** 許可リストに合わない・ライセンス全文がないパッケージの一覧（なければ空）。 */
export function findLicenseProblems(
  entries: readonly PackageEntry[],
  allowlist: readonly string[] = ALLOWED_LICENSES,
  exceptions: readonly string[] = LICENSE_TEXT_EXCEPTIONS,
): string[] {
  const problems: string[] = [];
  for (const e of entries) {
    const id = `${e.name}@${e.version}`;
    if (e.license === undefined) {
      problems.push(`${id}: ライセンスが package.json にありません`);
    } else if (!isLicenseAllowed(e.license, allowlist)) {
      problems.push(`${id}: ライセンス「${e.license}」は許可リストにありません`);
    } else if (e.licenseTexts.length === 0 && !isTextException(e.name, e.version, exceptions)) {
      problems.push(
        `${id}: ライセンス全文のファイル（LICENSE など）が見つかりません。表記を確かめ、LICENSE_TEXT_EXCEPTIONS（third-party-notices.ts）の一覧を更新してください`,
      );
    }
    for (const f of e.skippedFiles ?? []) {
      problems.push(
        `${id}: ${f} を読めません（リンク先がパッケージの外にある・大きすぎる・読めない）`,
      );
    }
  }
  return problems.sort();
}

const LICENSE_FILE = /^(licen[cs]e|copying)([-_.].*)?$/i;
const NOTICE_FILE = /^notice([-_.].*)?$/i;

const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function normalizeText(text: string): string {
  return text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** target が root の中（root そのものは含まない）にあるか。どちらも実体のパス（realpath）で渡す。 */
function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function realpathOrNull(p: string): string | null {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
}

/**
 * LICENSE・NOTICE を読む（SEC-141 ③）。通常のファイルで、実体（realpath）がパッケージのフォルダの中にあり、
 * 大きさが上限以内のものだけを読む。それ以外は読まず、skipped に名前を入れる（ディレクトリは対象外なので無言で除く）。
 */
function readTexts(
  dir: string,
  pattern: RegExp,
  skipped: string[],
): { file: string; text: string }[] {
  const realDir = realpathSync.native(dir);
  const out: { file: string; text: string }[] = [];
  for (const file of readdirSync(dir)
    .filter((f) => pattern.test(f))
    .sort(byCodePoint)) {
    try {
      const real = realpathSync.native(path.join(dir, file));
      const st = statSync(real);
      if (!st.isFile()) continue;
      if (!isInside(realDir, real) || st.size > MAX_TEXT_FILE_BYTES) {
        skipped.push(file);
        continue;
      }
      const text = normalizeText(readFileSync(real, 'utf8'));
      if (text !== '') out.push({ file, text });
    } catch {
      skipped.push(file);
    }
  }
  return out;
}

/** package.json を読む。なければ・壊れていれば・オブジェクトでなければ null。 */
function readPackageJson(dir: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function entryFromPackageJson(dir: string, pkg: Record<string, unknown>): PackageEntry | null {
  const name = pkg['name'];
  const version = pkg['version'];
  if (typeof name !== 'string' || typeof version !== 'string') return null;
  const homepage = pkg['homepage'];
  const repo = pkg['repository'];
  const repository =
    typeof repo === 'string'
      ? repo
      : repo &&
          typeof repo === 'object' &&
          typeof (repo as Record<string, unknown>)['url'] === 'string'
        ? ((repo as Record<string, unknown>)['url'] as string)
        : undefined;
  const skippedFiles: string[] = [];
  const licenseTexts = readTexts(dir, LICENSE_FILE, skippedFiles);
  const noticeTexts = readTexts(dir, NOTICE_FILE, skippedFiles);
  return {
    name,
    version,
    license: licenseFromPackageJson(pkg),
    repository: repository === '' ? undefined : repository,
    homepage: typeof homepage === 'string' && homepage !== '' ? homepage : undefined,
    licenseTexts,
    noticeTexts,
    ...(skippedFiles.length > 0 ? { skippedFiles } : {}),
  };
}

/** パッケージのフォルダから、一覧の一項目を作る。package.json が読めない・名前や版が文字列でないときは null。 */
export function readPackageEntry(dir: string): PackageEntry | null {
  const pkg = readPackageJson(dir);
  return pkg ? entryFromPackageJson(dir, pkg) : null;
}

/**
 * パッケージの dependencies（実行時の依存。devDependencies・peerDependencies は含めない）の名前。
 * optionalDependencies はたどらない（RV7-022）。今の構成では、optionalDependencies だけを通ってバンドルに入る
 * コードはなく（バンドルに入ったものはモジュールとして一覧に現れる）、影響がない。将来、optionalDependencies の
 * コードを自分の配布物に取り込むパッケージが入ったら、ここに足す。
 */
function runtimeDependencyNames(pkg: Record<string, unknown>): string[] {
  const deps = pkg['dependencies'];
  return deps && typeof deps === 'object' ? Object.keys(deps).sort(byCodePoint) : [];
}

/** npm のパッケージ名の形（スコープつきも）。`..` や区切りを含む名前は、フォルダの外を指せるので受け付けない（SEC-141 ①）。 */
const NPM_NAME = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i;

export function isValidPackageName(name: string): boolean {
  return name.length <= 214 && NPM_NAME.test(name) && !name.includes('..');
}

/** 依存 name を、パッケージ dir の位置から node_modules を上にたどって探す（pnpm の入れ子の配置にも合う）。 */
function resolveDependencyDir(fromDir: string, name: string): string | null {
  let current = path.dirname(fromDir);
  for (;;) {
    const candidate = path.join(
      path.basename(current) === 'node_modules' ? current : path.join(current, 'node_modules'),
      name,
    );
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export interface CollectOptions {
  /**
   * パッケージのフォルダの実体（realpath）が入っていてよい node_modules のフォルダ（ワークスペースの node_modules。
   * pnpm の `.pnpm` はその下）。これらの外のフォルダは、問題として報告し、読まない（SEC-141 ②）。
   */
  allowedRoots: readonly string[];
}

export interface CollectResult {
  entries: PackageEntry[];
  /** パッケージを特定できない・読んではいけない場所にあるもの（ビルドを止める） */
  problems: string[];
}

/**
 * モジュール ID の集まりから、重複のない一覧（名前・版の順）を作る。
 * バンドルに入ったパッケージに加えて、その実行時の依存（dependencies）を、たどれる限り含める。
 * 理由：パッケージによっては、依存のコードを自分の配布物にそのまま取り込んでいる（例：@svar-ui/gantt-store の dist に
 * date-fns が入っている）。その場合、依存はモジュールとしては現れないが、コードはバンドルに入っている。
 * 実際に入っていない依存まで載る場合があるが、載せすぎる側に倒す（表記の漏れを避ける）。
 * フォルダが特定できないとき（package.json がない・壊れている・名前や版がない）は、黙って捨てず problems に入れる（RV7-021）。
 */
export function collectEntries(
  moduleIds: Iterable<string>,
  options: CollectOptions,
): CollectResult {
  const roots = options.allowedRoots
    .map((r) => realpathOrNull(r))
    .filter((r): r is string => r !== null);
  const problems: string[] = [];
  const queue: string[] = [];
  for (const id of moduleIds) {
    const dir = packageDirFromModuleId(id);
    if (dir) queue.push(dir);
  }
  const byKey = new Map<string, PackageEntry>();
  const visited = new Set<string>();
  const display = (dir: string): string => {
    const marker = '/node_modules/';
    const at = dir.lastIndexOf(marker);
    return at >= 0 ? dir.slice(at + marker.length) : path.basename(dir);
  };
  while (queue.length > 0) {
    const dir = queue.shift() as string;
    if (visited.has(dir)) continue;
    visited.add(dir);
    const real = realpathOrNull(dir);
    if (real === null || !roots.some((r) => isInside(r, real))) {
      problems.push(
        `${display(dir)}: パッケージのフォルダが、許可した node_modules の外にあるか、存在しません（読みません）`,
      );
      continue;
    }
    const pkg = readPackageJson(dir);
    const entry = pkg ? entryFromPackageJson(dir, pkg) : null;
    if (!pkg || !entry) {
      problems.push(
        `${display(dir)}: パッケージを特定できません（package.json が読めない、または名前・版が文字列でない）`,
      );
      continue;
    }
    const key = `${entry.name}@${entry.version}`;
    if (byKey.has(key)) continue;
    byKey.set(key, entry);
    for (const dep of runtimeDependencyNames(pkg)) {
      if (!isValidPackageName(dep)) {
        problems.push(
          `${key}: 依存の名前「${dep}」が npm のパッケージ名の形ではありません（読みません）`,
        );
        continue;
      }
      // 実体のフォルダ（real）の隣も探す（リンク経由で見つかったモジュールのため）
      const depDir = resolveDependencyDir(dir, dep) ?? resolveDependencyDir(real, dep);
      if (depDir) queue.push(depDir);
    }
  }
  return {
    entries: [...byKey.values()].sort(
      (a, b) => byCodePoint(a.name, b.name) || byCodePoint(a.version, b.version),
    ),
    problems: problems.sort(),
  };
}

const RULE = '='.repeat(72);
const THIN = '-'.repeat(72);

/** 手書きの前書き（THIRD_PARTY_NOTICES.md）と、生成した一覧を一つのテキストにする。同じ入力なら同じ出力。 */
export function renderNotices(
  header: string,
  entries: readonly PackageEntry[],
  allowlist: readonly string[] = ALLOWED_LICENSES,
): string {
  const out: string[] = [normalizeText(header), '', RULE];
  out.push('Packages bundled in the web app (generated at build time)');
  out.push(RULE, '');
  out.push(
    `This section is generated from the production dependencies that are bundled into the web app, including transitive ones and the runtime dependencies of bundled packages (${entries.length} packages).`,
  );
  out.push('Development and build-only tools are not listed.', '');
  for (const e of entries) {
    const elected = electedLicense(e.license, allowlist);
    out.push(
      THIN,
      `${e.name} ${e.version}`,
      `License: ${e.license ?? 'UNKNOWN'}${elected !== undefined ? ` (Elected: ${elected})` : ''}`,
    );
    if (e.homepage) out.push(`Homepage: ${e.homepage}`);
    if (e.repository) out.push(`Repository: ${e.repository}`);
    out.push('');
    if (e.licenseTexts.length === 0) {
      out.push(
        'The package declares this license in its package.json but does not ship a license file.',
        e.name.startsWith('@svar-ui/')
          ? 'The license text of the SVAR (XB Software) packages is given in the hand-written section above.'
          : 'See the repository for the license text and the copyright notice.',
        '',
      );
    }
    for (const t of e.licenseTexts) out.push(t.text, '');
    for (const t of e.noticeTexts) out.push(`NOTICE (${t.file}):`, '', t.text, '');
  }
  out.push(THIN, '');
  return out.join('\n');
}

export interface NoticesPluginOptions {
  /** 手書きの前書きのファイル（THIRD_PARTY_NOTICES.md）の絶対パス */
  headerFile: string;
  allowlist?: readonly string[];
  /** 全文なしを認めるパッケージ（`名前@版`）。試験用。既定は LICENSE_TEXT_EXCEPTIONS */
  textExceptions?: readonly string[];
  /** ワークスペースのルート（pnpm-workspace.yaml のあるフォルダ）。省略時は Vite の root から上にたどって探す */
  workspaceRoot?: string;
}

/** root から上へ pnpm-workspace.yaml を探す。なければ root。 */
function findWorkspaceRoot(root: string): string {
  let current = root;
  for (;;) {
    if (existsSync(path.join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = path.dirname(current);
    if (parent === current) return root;
    current = parent;
  }
}

/**
 * Vite のプラグイン。ビルドの最後（generateBundle。ビルドのときだけ動く）に、一覧を検査して `third-party-notices.txt` を出す。
 * 開発サーバーでは、同じ URL で手書きの前書きだけを返す（依存の一覧はビルドのモジュールの集まりから作るので、開発サーバーにはない。RVF-009）。
 */
export function thirdPartyNoticesPlugin(options: NoticesPluginOptions): Plugin {
  const allowlist = options.allowlist ?? ALLOWED_LICENSES;
  const exceptions = options.textExceptions ?? LICENSE_TEXT_EXCEPTIONS;
  let allowedRoots: string[] = [];
  return {
    name: 'third-party-notices',
    configResolved(config) {
      const workspace = options.workspaceRoot ?? findWorkspaceRoot(config.root);
      allowedRoots = [
        ...new Set([path.join(workspace, 'node_modules'), path.join(config.root, 'node_modules')]),
      ];
    },
    configureServer(server) {
      server.middlewares.use(
        staticTextMiddleware(
          devUrlPath(server, NOTICES_FILE_NAME),
          () =>
            `${readFileSync(options.headerFile, 'utf8')}
（開発サーバーでは、ビルドで生成する依存パッケージの一覧は含まれません。）
`,
        ),
      );
    },
    generateBundle(_outputOptions, bundle) {
      const ids = new Set<string>(this.getModuleIds());
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk') for (const id of Object.keys(item.modules)) ids.add(id);
      }
      const { entries, problems: collectProblems } = collectEntries(ids, { allowedRoots });
      const problems = [...collectProblems, ...findLicenseProblems(entries, allowlist, exceptions)];
      if (problems.length > 0) {
        this.error(
          `第三者ライセンスの検査に失敗しました（許可：${allowlist.join('、')}）:\n${problems
            .map((p) => `  - ${p}`)
            .join('\n')}`,
        );
      }
      this.emitFile({
        type: 'asset',
        fileName: NOTICES_FILE_NAME,
        source: renderNotices(readFileSync(options.headerFile, 'utf8'), entries, allowlist),
      });
    },
  };
}
