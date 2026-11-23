import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';
import { NOTICES_FILE_NAME, thirdPartyNoticesPlugin } from './third-party-notices.js';

/**
 * プラグインを通した試験（RV7-023）。小さな仮のプロジェクトで、本物の `vite build` を動かす。
 * 仮のソースは test-fixtures/notices。node_modules は git 管理外なので、試験の中で一時フォルダに
 * `fake-modules` を `node_modules` として写して作る。
 */
const fixtures = path.join(import.meta.dirname, 'test-fixtures', 'notices');
const tmpRoot = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'notices-build-')));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));

const HEADER = '# Header for the fixture\n\nNot included: nothing.\n';

async function buildFixture(entryFile: string) {
  const root = mkdtempSync(path.join(tmpRoot, 'p-'));
  cpSync(path.join(fixtures, 'fake-modules'), path.join(root, 'node_modules'), {
    recursive: true,
  });
  cpSync(path.join(fixtures, entryFile), path.join(root, entryFile));
  const headerFile = path.join(root, 'HEADER.md');
  writeFileSync(headerFile, HEADER);
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [thirdPartyNoticesPlugin({ headerFile, workspaceRoot: root })],
    build: { write: false, rollupOptions: { input: path.join(root, entryFile) } },
  });
  const list = Array.isArray(result) ? result : [result];
  return list.flatMap((r) => ('output' in r ? r.output : []));
}

describe('vite build にプラグインを通す', () => {
  it('許可されたライセンスだけなら third-party-notices.txt が出る（前書き・全文・OR の選択つき）', async () => {
    const outputs = await buildFixture('main-ok.js');
    const asset = outputs.find((o) => o.fileName === NOTICES_FILE_NAME);
    expect(asset?.type).toBe('asset');
    const text = String((asset as { source: string | Uint8Array }).source);
    expect(text.startsWith('# Header for the fixture')).toBe(true);
    expect(text).toContain('fake-ok 1.0.0\nLicense: MIT\n');
    expect(text).toContain('Copyright (c) Fake Author (fake-ok)');
    expect(text).toContain('fake-or 1.0.0\nLicense: (GPL-3.0-only OR MIT) (Elected: MIT)');
    expect(text).toContain('(2 packages)');
    expect(text).not.toContain(tmpRoot);
  });

  it('許可リストにないライセンス（GPL）のパッケージが入ると、ビルドが失敗する', async () => {
    await expect(buildFixture('main-gpl.js')).rejects.toThrow(
      /第三者ライセンスの検査に失敗[\s\S]*fake-gpl@1\.0\.0.*GPL-3\.0-only/,
    );
  });

  it('全文がなく、例外の一覧にもないパッケージが入ると、ビルドが失敗する（一覧の更新を求める）', async () => {
    await expect(buildFixture('main-nolicense.js')).rejects.toThrow(
      /fake-nolicense@1\.0\.0[\s\S]*LICENSE_TEXT_EXCEPTIONS/,
    );
  });
});
