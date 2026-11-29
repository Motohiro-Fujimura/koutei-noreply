// ST-04：採取した API の標準出力（第1引数）に、試験で使った秘密の値（第2引数の JSON）が出ていないかを数える。
// 値は出力しない。出すのは、型ごとの「探した値の数」「見つかった件数（元の形・JSON の escape・URL 符号化・Base64）」と、
// 見つかった場合の行番号・行内の項目名だけ。
import { readFileSync } from 'node:fs';

const [logPath, valuesPath] = process.argv.slice(2);
const raw = readFileSync(logPath, 'utf8');
const lines = raw.split(/\r?\n/);
const { entries } = JSON.parse(readFileSync(valuesPath, 'utf8'));

function forms(v) {
  const out = new Set([v]);
  out.add(JSON.stringify(v).slice(1, -1));
  out.add(encodeURIComponent(v));
  out.add(Buffer.from(v, 'utf8').toString('base64').replace(/=+$/, ''));
  out.add(Buffer.from(v, 'utf8').toString('hex'));
  return [...out].filter((s) => s.length >= 3);
}

const isCode = (kind) => kind.startsWith('TOTPのコード');
const byKind = new Map();
const hitDetail = [];
for (const e of entries) {
  const k = byKind.get(e.kind) ?? { searched: 0, distinct: new Set(), hits: 0 };
  k.searched++;
  k.distinct.add(e.value);
  for (const f of forms(e.value)) {
    // 6 桁のコードは、数字の並びの一部（時刻・ID）に当たらないよう前後が数字でないものだけ数える
    const re = isCode(e.kind)
      ? new RegExp(`(?<![0-9])${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9])`, 'g')
      : null;
    lines.forEach((line, i) => {
      const n = re ? (line.match(re) ?? []).length : line.split(f).length - 1;
      if (n > 0) {
        k.hits += n;
        const keys = [...line.matchAll(/"([A-Za-z_]+)":/g)].map((m) => m[1]).slice(0, 12);
        hitDetail.push({ kind: e.kind, label: e.label, line: i + 1, count: n, keys });
      }
    });
  }
  byKind.set(e.kind, k);
}

// 補助の検索：秘密を示す項目名・ヘッダー名が値を持って出ていないか（値は出さない）
const named = [
  ['Cookie ヘッダー', /"?cookie"?\s*[:=]/i],
  ['Set-Cookie', /set-cookie/i],
  ['__Host-sid という名前', /__Host-sid/],
  ['X-CSRF-Token という名前', /x-csrf-token/i],
  ['Authorization', /authorization/i],
  ['password という名前（項目名）', /password/i],
  ['otpauth://', /otpauth:\/\//i],
  ['argon2 のハッシュ', /\$argon2/],
];

console.log(`ログ：${lines.filter((l) => l !== '').length} 行 / ${raw.length} 文字`);
console.log('--- 型ごと（探した値の数 / 見つかった件数）');
for (const [kind, k] of byKind) {
  console.log(`${kind}\t探した値 ${k.distinct.size}\t見つかった ${k.hits}`);
}
console.log(`--- 合計の見つかった件数：${[...byKind.values()].reduce((a, k) => a + k.hits, 0)}`);
if (hitDetail.length > 0) {
  console.log('--- 見つかった箇所（値は出さない）');
  for (const h of hitDetail) console.log(JSON.stringify(h));
}
console.log('--- 補助の検索（名前・形。値の有無は行の確認で）');
for (const [name, re] of named) {
  const idx = lines.map((l, i) => (re.test(l) ? i + 1 : 0)).filter((n) => n > 0);
  console.log(
    `${name}\t${idx.length} 行${idx.length > 0 ? `（行 ${idx.slice(0, 10).join(',')}）` : ''}`,
  );
}
