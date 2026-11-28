#!/usr/bin/env node
// vitest の JSON 結果（--reporter=json）を読み、「省略（skip）・保留（todo）が 0 件」であることを確かめる（ST-02）。
// 7a で Windows のため省略された 8 件（web 1・infra 7）を、Linux の CI で実際に実行して合格したことの証拠にする。
// 使い方：node scripts/ci-assert-no-skips.mjs <結果1.json> [<結果2.json> ...]
// 終了コード：0 合格（success・失敗 0・失敗スイート 0・省略 0・保留 0・実行 1 件以上）／1 不合格／
//             2 使い方の誤り・読めない・JSON の形が違う
// 出力は要約（GITHUB_STEP_SUMMARY）にそのまま貼れるよう、行頭を「- 」にしている。
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('使い方：node scripts/ci-assert-no-skips.mjs <結果.json>...');
  process.exit(2);
}
const NUM_KEYS = [
  'numTotalTests',
  'numPassedTests',
  'numFailedTests',
  'numPendingTests',
  'numTodoTests',
  'numFailedTestSuites',
];
let bad = false;
for (const f of files) {
  let j;
  try {
    j = JSON.parse(readFileSync(f, 'utf8'));
  } catch (e) {
    console.error(`${f}：読めない（${e instanceof Error ? e.message : String(e)}）`);
    process.exit(2);
  }
  // 形の確認：vitest の JSON の形でなければ、合格・不合格を判断せず exit 2（RVF-049）
  const shapeOk =
    j !== null &&
    typeof j === 'object' &&
    typeof j.success === 'boolean' &&
    NUM_KEYS.every((k) => Number.isInteger(j[k]) && j[k] >= 0);
  if (!shapeOk) {
    console.error(`${f}：vitest の JSON の形ではない（success・${NUM_KEYS.join('・')} が要る）`);
    process.exit(2);
  }
  const total = j.numTotalTests;
  const passed = j.numPassedTests;
  const failed = j.numFailedTests;
  const skipped = j.numPendingTests;
  const todo = j.numTodoTests;
  const failedSuites = j.numFailedTestSuites;
  const ok =
    j.success === true &&
    failedSuites === 0 &&
    total > 0 &&
    failed === 0 &&
    skipped === 0 &&
    todo === 0 &&
    passed === total;
  console.log(
    `- ${ok ? '合格' : '不合格'}  ${f}：実行 ${total}・合格 ${passed}・失敗 ${failed}・失敗スイート ${failedSuites}・省略 ${skipped}・保留 ${todo}`,
  );
  if (!ok) bad = true;
}
process.exit(bad ? 1 : 0);
