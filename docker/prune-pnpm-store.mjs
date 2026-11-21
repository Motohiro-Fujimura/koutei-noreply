// pnpm の仮想ストア（node_modules/.pnpm）から、指定したパッケージから辿れない依存を取り除く（Dockerfile の migrate-tools 段）。
// `pnpm deploy`（開発用の依存を含む）で入れた node_modules から、prisma の CLI とその依存だけを残す（RV6-021・SEC-127 ①）。
// 使い方：node prune-pnpm-store.mjs <node_modules> <残す最上位のパッケージ名…>
import { lstatSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';

const [nodeModules, ...roots] = process.argv.slice(2);
if (!nodeModules || roots.length === 0) {
  console.error('使い方：node prune-pnpm-store.mjs <node_modules> <パッケージ名…>');
  process.exit(2);
}

const store = realpathSync(join(nodeModules, '.pnpm'));
const idOf = (real) =>
  real.startsWith(store + sep) ? real.slice(store.length + 1).split(sep)[0] : null;

// 残す仮想ストアの項目（<名前>@<版>…）：最上位のパッケージから、兄弟のシンボリックリンクをたどって集める
const keep = new Set();
const queue = [];
const add = (id) => {
  if (id && !keep.has(id)) {
    keep.add(id);
    queue.push(id);
  }
};
for (const name of roots) add(idOf(realpathSync(join(nodeModules, name))));
while (queue.length > 0) {
  const dir = join(store, queue.pop(), 'node_modules');
  for (const entry of readdirSync(dir)) {
    const entries = entry.startsWith('@')
      ? readdirSync(join(dir, entry)).map((e) => join(entry, e))
      : [entry];
    for (const e of entries) {
      const p = join(dir, e);
      if (lstatSync(p).isSymbolicLink()) add(idOf(realpathSync(p)));
    }
  }
}

for (const id of readdirSync(store)) {
  if (!keep.has(id)) rmSync(join(store, id), { recursive: true, force: true });
}
// 最上位：残すパッケージと .pnpm 以外を消す。.bin は prisma だけ
for (const entry of readdirSync(nodeModules)) {
  if (entry === '.pnpm' || roots.includes(entry)) continue;
  if (entry === '.bin') {
    for (const bin of readdirSync(join(nodeModules, '.bin'))) {
      if (!bin.startsWith('prisma')) rmSync(join(nodeModules, '.bin', bin), { force: true });
    }
    continue;
  }
  rmSync(join(nodeModules, entry), { recursive: true, force: true });
}
console.log(`残した依存：${keep.size} 件`);
