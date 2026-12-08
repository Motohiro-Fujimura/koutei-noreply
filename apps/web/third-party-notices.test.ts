import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ALLOWED_LICENSES,
  LICENSE_TEXT_EXCEPTIONS,
  MAX_TEXT_FILE_BYTES,
  collectEntries,
  electedLicense,
  findLicenseProblems,
  isLicenseAllowed,
  isValidPackageName,
  licenseFromPackageJson,
  packageDirFromModuleId,
  readPackageEntry,
  renderNotices,
  type PackageEntry,
} from './third-party-notices.js';

const tmpRoot = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'notices-test-')));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

/** node_modules/<name> の形でパッケージを作る */
function makePkg(
  root: string,
  name: string,
  pkg: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  const dir = path.join(root, 'node_modules', ...name.split('/'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, ...pkg }));
  for (const [f, text] of Object.entries(files)) writeFileSync(path.join(dir, f), text);
  return dir;
}

/** 試験の用意：ディレクトリのリンク（Windows ではジャンクション。権限は要らない）。作れなければ false */
function linkDir(target: string, at: string): boolean {
  try {
    mkdirSync(path.dirname(at), { recursive: true });
    symlinkSync(target, at, 'junction');
    return true;
  } catch {
    return false;
  }
}

function entry(over: Partial<PackageEntry> = {}): PackageEntry {
  return {
    name: 'a',
    version: '1.0.0',
    license: 'MIT',
    homepage: undefined,
    repository: undefined,
    licenseTexts: [{ file: 'LICENSE', text: 'text' }],
    noticeTexts: [],
    ...over,
  };
}

describe('isLicenseAllowed（許可リスト）', () => {
  it.each(ALLOWED_LICENSES)('%s は許可する', (id) => {
    expect(isLicenseAllowed(id)).toBe(true);
  });

  it.each([undefined, '', 'GPL-3.0', 'LGPL-2.1-only', 'UNLICENSED', 'SEE LICENSE IN LICENSE.txt'])(
    '%s は許可しない',
    (id) => {
      expect(isLicenseAllowed(id)).toBe(false);
    },
  );

  it('OR はどれか一つが許可ならよい。AND は全部が許可のときだけ', () => {
    expect(isLicenseAllowed('(MIT OR CC0-1.0)')).toBe(true);
    expect(isLicenseAllowed('(GPL-3.0 OR MIT)')).toBe(true);
    expect(isLicenseAllowed('(GPL-3.0 OR LGPL-3.0)')).toBe(false);
    expect(isLicenseAllowed('(MIT AND BSD-3-Clause)')).toBe(true);
    expect(isLicenseAllowed('(MIT AND GPL-3.0)')).toBe(false);
    expect(isLicenseAllowed('MIT AND (ISC OR GPL-2.0-only)')).toBe(true);
  });

  it('演算子 AND・OR・WITH は大文字だけ。識別子は大文字小文字を区別しない（RV7-024）', () => {
    expect(isLicenseAllowed('MIT or ISC')).toBe(false);
    expect(isLicenseAllowed('(MIT and ISC)')).toBe(false);
    expect(isLicenseAllowed('Apache-2.0 with LLVM-exception')).toBe(false);
    expect(isLicenseAllowed('MIT OR ISC')).toBe(true);
    expect(isLicenseAllowed('mit OR Isc')).toBe(true);
    expect(isLicenseAllowed('(mit AND bsd-3-clause)')).toBe(true);
  });

  it('例外つき（WITH）・壊れた式は許可しない。識別子の大文字小文字は区別しない', () => {
    expect(isLicenseAllowed('Apache-2.0 WITH LLVM-exception')).toBe(false);
    expect(isLicenseAllowed('(MIT')).toBe(false);
    expect(isLicenseAllowed('MIT OR')).toBe(false);
    expect(isLicenseAllowed('MIT ISC')).toBe(false);
    expect(isLicenseAllowed('mit')).toBe(true);
  });

  it('許可リストを引数で差し替えられる（既定は黙って広げない）', () => {
    expect(isLicenseAllowed('MPL-2.0')).toBe(false);
    expect(isLicenseAllowed('MPL-2.0', ['MPL-2.0'])).toBe(true);
  });
});

describe('electedLicense（OR で選んだライセンス。SEC-142 ④）', () => {
  it('式に書かれた順で、最初に許可されるものを選ぶ。決まった結果になる', () => {
    expect(electedLicense('(MIT OR CC0-1.0)')).toBe('MIT');
    expect(electedLicense('(CC0-1.0 OR MIT)')).toBe('CC0-1.0');
    expect(electedLicense('(GPL-3.0-only OR ISC)')).toBe('ISC');
    expect(electedLicense('MIT AND (GPL-2.0-only OR ISC)')).toBe('MIT AND ISC');
  });

  it('OR を含まない式・どれも許可されない式は undefined', () => {
    expect(electedLicense('MIT')).toBeUndefined();
    expect(electedLicense('(MIT AND ISC)')).toBeUndefined();
    expect(electedLicense('(GPL-2.0-only OR LGPL-3.0-only)')).toBeUndefined();
    expect(electedLicense(undefined)).toBeUndefined();
  });
});

describe('licenseFromPackageJson', () => {
  it('文字列・{type}・古い licenses 配列を読む。なければ undefined', () => {
    expect(licenseFromPackageJson({ license: 'MIT' })).toBe('MIT');
    expect(licenseFromPackageJson({ license: { type: 'ISC' } })).toBe('ISC');
    expect(licenseFromPackageJson({ licenses: [{ type: 'MIT' }] })).toBe('MIT');
    expect(licenseFromPackageJson({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toBe(
      '(MIT OR Apache-2.0)',
    );
    expect(licenseFromPackageJson({})).toBeUndefined();
    expect(licenseFromPackageJson({ license: '  ' })).toBeUndefined();
  });
});

describe('packageDirFromModuleId', () => {
  it('pnpm の入れ子の配置から、パッケージのフォルダを取り出す（スコープつきも）', () => {
    expect(
      packageDirFromModuleId(
        'C:\\x\\node_modules\\.pnpm\\react@19.3.1\\node_modules\\react\\cjs\\react.production.js',
      ),
    ).toBe('C:/x/node_modules/.pnpm/react@19.3.1/node_modules/react');
    expect(
      packageDirFromModuleId(
        '/x/node_modules/.pnpm/a/node_modules/@mantine/core/esm/index.mjs?v=1',
      ),
    ).toBe('/x/node_modules/.pnpm/a/node_modules/@mantine/core');
  });

  it('自前のコード・仮想モジュールは対象外', () => {
    expect(packageDirFromModuleId('/repo/apps/web/src/main.tsx')).toBeNull();
    expect(packageDirFromModuleId('/repo/packages/shared/src/index.ts')).toBeNull();
    expect(packageDirFromModuleId('\0vite/preload-helper.js')).toBeNull();
  });
});

describe('collectEntries・readPackageEntry', () => {
  const collect = (root: string, ids: string[]) =>
    collectEntries(ids, { allowedRoots: [path.join(root, 'node_modules')] });

  it('バンドルに入ったパッケージと、その実行時の依存だけを集める（devDependencies・optionalDependencies・無関係なものは入らない）', () => {
    const root = mkdtempSync(path.join(tmpRoot, 'c1-'));
    const a = makePkg(
      root,
      '@s/a',
      {
        version: '2.0.0',
        license: 'MIT',
        dependencies: { dep: '1' },
        devDependencies: { dev: '1' },
        optionalDependencies: { opt: '1' },
      },
      { LICENSE: 'A license\r\n', NOTICE: 'A notice' },
    );
    makePkg(root, 'dep', { version: '1.0.0', license: 'ISC' }, { 'LICENSE.md': 'dep license' });
    makePkg(root, 'dev', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'dev' });
    makePkg(root, 'opt', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'opt' });
    makePkg(root, 'unrelated', { version: '9.9.9', license: 'MIT' }, { LICENSE: 'x' });

    const { entries: list, problems } = collect(root, [
      path.join(a, 'index.js'),
      path.join(a, 'other.js'),
      '/x/src/a.ts',
    ]);
    expect(problems).toEqual([]);
    // optionalDependencies はたどらない（RV7-022。限界として third-party-notices.ts に書いている）
    expect(list.map((e) => `${e.name}@${e.version}`)).toEqual(['@s/a@2.0.0', 'dep@1.0.0']);
    expect(list[0]?.licenseTexts).toEqual([{ file: 'LICENSE', text: 'A license' }]);
    expect(list[0]?.noticeTexts).toEqual([{ file: 'NOTICE', text: 'A notice' }]);
  });

  it('同じ名前の別の版は別の項目にする。名前・版の順に並べる', () => {
    const r1 = mkdtempSync(path.join(tmpRoot, 'c2a-'));
    const r2 = mkdtempSync(path.join(tmpRoot, 'c2b-'));
    const b2 = makePkg(r1, 'b', { version: '2.0.0', license: 'MIT' }, { LICENSE: 'b2' });
    const b10 = makePkg(r2, 'b', { version: '10.0.0', license: 'MIT' }, { LICENSE: 'b10' });
    const a = makePkg(r1, 'a', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'a' });
    const { entries } = collectEntries([b10 + '/x.js', b2 + '/x.js', a + '/x.js'], {
      allowedRoots: [path.join(r1, 'node_modules'), path.join(r2, 'node_modules')],
    });
    expect(entries.map((e) => `${e.name}@${e.version}`)).toEqual([
      'a@1.0.0',
      'b@10.0.0',
      'b@2.0.0',
    ]);
  });

  it('入力の順が違っても同じ結果になる', () => {
    const root = mkdtempSync(path.join(tmpRoot, 'c4-'));
    const x = makePkg(root, 'x', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'x' });
    const y = makePkg(root, 'y', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'y' });
    expect(collect(root, [x + '/i.js', y + '/i.js'])).toEqual(
      collect(root, [y + '/i.js', x + '/i.js']),
    );
  });

  it('readPackageEntry：package.json がない・壊れている・名前や版がないフォルダは null', () => {
    const root = mkdtempSync(path.join(tmpRoot, 'c3-'));
    expect(readPackageEntry(path.join(root, 'nothing'))).toBeNull();
    expect(readPackageEntry(makePkg(root, 'noversion', { license: 'MIT' }))).toBeNull();
    const broken = makePkg(root, 'broken', { version: '1.0.0' });
    writeFileSync(path.join(broken, 'package.json'), '{ not json');
    expect(readPackageEntry(broken)).toBeNull();
  });

  it('バンドルに入ったモジュールのフォルダを特定できないときは、捨てずに問題にする（RV7-021）', () => {
    const root = mkdtempSync(path.join(tmpRoot, 'c5-'));
    const noPkg = path.join(root, 'node_modules', 'nopkg');
    mkdirSync(noPkg, { recursive: true });
    const noVersion = makePkg(root, 'noversion', { license: 'MIT' });
    const broken = makePkg(root, 'broken', { version: '1.0.0' });
    writeFileSync(path.join(broken, 'package.json'), '{ not json');
    const ok = makePkg(root, 'ok', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'ok' });
    const { entries, problems } = collect(root, [
      noPkg + '/i.js',
      noVersion + '/i.js',
      broken + '/i.js',
      ok + '/i.js',
    ]);
    expect(entries.map((e) => e.name)).toEqual(['ok']);
    expect(problems).toHaveLength(3);
    for (const p of problems) expect(p).toMatch(/パッケージを特定できません/);
    expect(problems.join('\n')).toMatch(/nopkg/);
  });

  it('依存の名前は npm の名前の形だけ。`..` や区切りで外を指す名前は読まず、問題にする（SEC-141 ①）', () => {
    expect(isValidPackageName('react')).toBe(true);
    expect(isValidPackageName('@svar-ui/lib-dom')).toBe(true);
    expect(isValidPackageName('a.b_c~d-e')).toBe(true);
    for (const bad of [
      '..',
      '../x',
      '../../outside',
      '@a/../../x',
      '@a/b/c',
      'a/b',
      'a\\b',
      '/abs',
      'C:\\x',
      '',
      '.hidden',
      '@scope',
      'a..b',
    ]) {
      expect(isValidPackageName(bad), bad).toBe(false);
    }

    const root = mkdtempSync(path.join(tmpRoot, 'n1-'));
    // node_modules の外に、LICENSE つきのパッケージを置いておく
    const outside = path.join(root, 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(
      path.join(outside, 'package.json'),
      JSON.stringify({ name: 'outside', version: '1.0.0', license: 'MIT' }),
    );
    writeFileSync(path.join(outside, 'LICENSE'), 'secret');
    const a = makePkg(root, 'evil', {
      version: '1.0.0',
      license: 'MIT',
      dependencies: { '../outside': '1', '../../outside': '1' },
    });
    const { entries, problems } = collect(root, [a + '/i.js']);
    expect(entries.map((e) => e.name)).toEqual(['evil']);
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/npm のパッケージ名の形ではありません/);
  });

  it('pnpm の配置（リンクの先が .pnpm の中）でも、依存をたどって集められる（SEC-141 ②）', (ctx) => {
    const root = mkdtempSync(path.join(tmpRoot, 'p1-'));
    const store = path.join(root, 'node_modules', '.pnpm');
    const aReal = path.join(store, 'a@1.0.0', 'node_modules', 'a');
    const depReal = path.join(store, 'dep@2.0.0', 'node_modules', 'dep');
    for (const [d, pkg] of [
      [aReal, { name: 'a', version: '1.0.0', license: 'MIT', dependencies: { dep: '2' } }],
      [depReal, { name: 'dep', version: '2.0.0', license: 'ISC' }],
    ] as const) {
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, 'package.json'), JSON.stringify(pkg));
      writeFileSync(path.join(d, 'LICENSE'), `${pkg.name} license`);
    }
    // a の隣に dep へのリンク（pnpm の入れ子の配置）、ルートの node_modules に a へのリンク
    const ok =
      linkDir(depReal, path.join(store, 'a@1.0.0', 'node_modules', 'dep')) &&
      linkDir(aReal, path.join(root, 'node_modules', 'a'));
    if (!ok) return ctx.skip();
    const options = { allowedRoots: [path.join(root, 'node_modules')] };
    const real = collectEntries([path.join(aReal, 'index.js')], options);
    expect(real.problems).toEqual([]);
    expect(real.entries.map((e) => `${e.name}@${e.version}`)).toEqual(['a@1.0.0', 'dep@2.0.0']);
    // ルートからのリンク経由で入ったモジュールでも同じ
    const viaLink = collectEntries([path.join(root, 'node_modules', 'a', 'index.js')], options);
    expect(viaLink.problems).toEqual([]);
    expect(viaLink.entries).toHaveLength(2);
  });

  it('実体が許可した node_modules の外にあるフォルダ（リンクで外を指す依存）は読まず、問題にする（SEC-141 ②）', (ctx) => {
    const root = mkdtempSync(path.join(tmpRoot, 'p2-'));
    const outside = mkdtempSync(path.join(tmpRoot, 'p2-out-'));
    writeFileSync(
      path.join(outside, 'package.json'),
      JSON.stringify({ name: 'linked', version: '1.0.0', license: 'MIT' }),
    );
    writeFileSync(path.join(outside, 'LICENSE'), 'outside');
    const a = makePkg(root, 'a', {
      version: '1.0.0',
      license: 'MIT',
      dependencies: { linked: '1' },
    });
    if (!linkDir(outside, path.join(root, 'node_modules', 'linked'))) return ctx.skip();
    const { entries, problems } = collect(root, [a + '/i.js']);
    expect(entries.map((e) => e.name)).toEqual(['a']);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/linked.*許可した node_modules の外/);
    // モジュールとして見つかったフォルダでも同じ
    const direct = collect(root, [path.join(root, 'node_modules', 'linked', 'i.js')]);
    expect(direct.entries).toEqual([]);
    expect(direct.problems).toHaveLength(1);
  });

  it('LICENSE・NOTICE は、1 MB を超えるものは読まず、問題にする。ディレクトリは読まない（SEC-141 ③）', () => {
    const root = mkdtempSync(path.join(tmpRoot, 'f0-'));
    const dir = makePkg(
      root,
      'files',
      { version: '1.0.0', license: 'MIT' },
      { LICENSE: 'real license', 'LICENSE-BIG': 'x'.repeat(MAX_TEXT_FILE_BYTES + 1) },
    );
    // 名前が LICENSE.d のディレクトリは、通常のファイルではないので読まない（報告もしない）
    mkdirSync(path.join(dir, 'LICENSE.d'));
    const e = readPackageEntry(dir);
    expect(e?.licenseTexts).toEqual([{ file: 'LICENSE', text: 'real license' }]);
    expect(e?.skippedFiles).toEqual(['LICENSE-BIG']);
  });

  it('LICENSE・NOTICE のリンクは、実体がパッケージの外なら読まず、中なら読む（SEC-141 ③）', (ctx) => {
    const root = mkdtempSync(path.join(tmpRoot, 'f1-'));
    const secretFile = path.join(root, 'secret.txt');
    writeFileSync(secretFile, 'TOP SECRET');
    const dir = makePkg(root, 'files', { version: '1.0.0', license: 'MIT' }, { LICENSE: 'real' });
    try {
      symlinkSync(secretFile, path.join(dir, 'NOTICE'), 'file');
      symlinkSync(path.join(dir, 'LICENSE'), path.join(dir, 'COPYING'), 'file');
    } catch {
      return ctx.skip(); // Windows で権限がないとファイルのリンクは作れない（Linux の CI で確かめる）
    }
    const e = readPackageEntry(dir);
    expect(e?.licenseTexts.map((t) => t.file)).toEqual(['COPYING', 'LICENSE']);
    expect(e?.noticeTexts).toEqual([]);
    expect(e?.skippedFiles).toEqual(['NOTICE']);
    expect(JSON.stringify(e)).not.toContain('TOP SECRET');
  });
});

describe('findLicenseProblems（ビルドを止める条件）', () => {
  it('許可リストにある・全文があるものは問題なし', () => {
    expect(
      findLicenseProblems([entry(), entry({ name: 'b', license: '(MIT OR CC0-1.0)' })]),
    ).toEqual([]);
  });

  it('ライセンスなし・許可リスト外・全文なしを、パッケージ名つきで報告する', () => {
    const problems = findLicenseProblems([
      entry({ name: 'nolic', license: undefined }),
      entry({ name: 'gpl', license: 'GPL-3.0' }),
      entry({ name: 'notext', licenseTexts: [] }),
    ]);
    expect(problems).toHaveLength(3);
    expect(problems.join('\n')).toMatch(/gpl@1\.0\.0.*GPL-3\.0/);
    expect(problems.join('\n')).toMatch(/nolic@1\.0\.0/);
    expect(problems.join('\n')).toMatch(/notext@1\.0\.0.*全文/);
  });

  it('全文を同梱しないことを認めた例外は、名前@版の完全一致の 25 件だけ（RV7-020）。全文なしでも通る。ライセンス自体は検査する', () => {
    expect(LICENSE_TEXT_EXCEPTIONS).toHaveLength(25);
    expect(LICENSE_TEXT_EXCEPTIONS.every((x) => /^(@[^/]+\/)?[^@/]+@\d/.test(x))).toBe(true);
    expect(
      findLicenseProblems([
        entry({ name: '@svar-ui/lib-dom', version: '0.14.0', licenseTexts: [] }),
        entry({ name: 'react-remove-scroll-bar', version: '2.3.8', licenseTexts: [] }),
      ]),
    ).toEqual([]);
    expect(
      findLicenseProblems([
        entry({
          name: '@svar-ui/lib-dom',
          version: '0.14.0',
          license: 'GPL-3.0',
          licenseTexts: [],
        }),
      ]),
    ).toHaveLength(1);
  });

  it('例外にない名前・例外にある名前の別の版は、全文がなければ止める。メッセージは、表記の確認と一覧の更新を求める', () => {
    const problems = findLicenseProblems([
      entry({ name: '@svar-ui/new-package', version: '1.0.0', licenseTexts: [] }),
      entry({ name: '@svar-ui/lib-dom', version: '0.15.0', licenseTexts: [] }),
      entry({ name: 'react-remove-scroll-bar', version: '2.3.9', licenseTexts: [] }),
      entry({ name: 'react-remove-scroll-bar-x', version: '2.3.8', licenseTexts: [] }),
    ]);
    expect(problems).toHaveLength(4);
    for (const p of problems) expect(p).toMatch(/LICENSE_TEXT_EXCEPTIONS.*更新/);
  });

  it('読まなかったファイルは問題として報告する', () => {
    const problems = findLicenseProblems([entry({ skippedFiles: ['LICENSE'] })]);
    expect(problems.join('\n')).toMatch(/a@1\.0\.0: LICENSE を読めません/);
  });
});

describe('renderNotices（出力）', () => {
  const entries = [
    entry({
      name: 'a',
      homepage: 'https://a.example',
      noticeTexts: [{ file: 'NOTICE', text: 'notice body' }],
    }),
    entry({ name: 'b', version: '2.0.0', license: 'ISC', licenseTexts: [] }),
  ];

  it('前書きを先頭にそのまま置き、名前・版・ライセンス・全文・NOTICE を出す', () => {
    const out = renderNotices('# Header\n\nNot included: x\n', entries);
    expect(out.startsWith('# Header\n\nNot included: x\n')).toBe(true);
    expect(out).toContain('a 1.0.0\nLicense: MIT\nHomepage: https://a.example');
    expect(out).toContain('text');
    expect(out).toContain('NOTICE (NOTICE):\n\nnotice body');
    expect(out).toContain('b 2.0.0\nLicense: ISC');
    expect(out).toContain('does not ship a license file');
    expect(out).toContain('(2 packages)');
  });

  it('OR の式は、選んだライセンスを書く（式に書かれた順で、最初に許可されるもの）。OR でない式には書かない', () => {
    const out = renderNotices('h', [
      entry({ name: 'x', license: '(MIT OR CC0-1.0)' }),
      entry({ name: 'y', license: '(GPL-3.0-only OR ISC)' }),
      entry({ name: 'z', license: 'MIT' }),
    ]);
    expect(out).toContain('x 1.0.0\nLicense: (MIT OR CC0-1.0) (Elected: MIT)');
    expect(out).toContain('y 1.0.0\nLicense: (GPL-3.0-only OR ISC) (Elected: ISC)');
    expect(out).toContain('z 1.0.0\nLicense: MIT\n');
  });

  it('同じ入力から同じ出力になる（日時・絶対パス・CR を含まない）', () => {
    const one = renderNotices('h', entries);
    const two = renderNotices('h', [...entries]);
    expect(two).toBe(one);
    expect(one).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(one).not.toContain(tmpRoot);
    expect(one).not.toContain('\r');
  });
});
