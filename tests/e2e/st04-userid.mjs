// ST-04（BUG-011・BUG-013・SEC-217）：採取した API の標準出力（第1引数）を、試験が記録した要求の識別子（第2引数 *.probes.json）と突き合わせる。
//  - 認証済みの 403・404・CSRF の `request rejected` の行に `userId`（期待した内部 ID）が入っていること
//  - 未認証・無効なセッションの行に `userId` が入っていないこと
//  - 行のキーに、ログイン ID・表示名・Cookie などの項目がないこと（キー名だけを出す。値は出さない）
//  - 水準 error（50 以上）・`unexpected error` の行の件数（BUG-011：NUL のログイン ID で 0 件であること）
// 値（内部 ID・識別子）は出力しない。出すのは件数・キー名・合否だけ。
import { readFileSync } from 'node:fs';

const [logPath, probesPath] = process.argv.slice(2);
const rows = [];
for (const line of readFileSync(logPath, 'utf8').split(/\r?\n/)) {
  const i = line.indexOf('{');
  if (i < 0) continue;
  try {
    rows.push(JSON.parse(line.slice(i)));
  } catch {
    /* JSON でない行（警告など）は数えない */
  }
}
const { probes } = JSON.parse(readFileSync(probesPath, 'utf8'));

let ng = 0;
console.log(`JSON の行：${rows.length}`);
console.log('--- 要求ごと（x-request-id で突き合わせ）');
const FORBID =
  /^(loginId|login_id|displayName|display_name|cookie|csrf|csrfToken|sid|sessionId|password|authorization)$/i;
for (const p of probes) {
  const hits = rows.filter((r) => r.reqId === p.reqId && r.msg === 'request rejected');
  let verdict = 'OK';
  let note = '';
  if (p.reqId === '') {
    verdict = 'NG';
    note = 'x-request-id がない';
  } else if (hits.length !== 1) {
    verdict = 'NG';
    note = `request rejected の行が ${hits.length} 件`;
  } else {
    const h = hits[0];
    const has = Object.prototype.hasOwnProperty.call(h, 'userId');
    if (p.expectUserId === null) {
      if (has) {
        verdict = 'NG';
        note = '入ってはならない userId が入っている';
      }
    } else if (!has) {
      verdict = 'NG';
      note = 'userId がない';
    } else if (h.userId !== p.expectUserId) {
      verdict = 'NG';
      note = 'userId が期待した内部 ID と違う';
    }
    const bad = Object.keys(h).filter((k) => FORBID.test(k));
    if (bad.length > 0) {
      verdict = 'NG';
      note += ` 不要な項目：${bad.join(',')}`;
    }
    note += ` keys=[${Object.keys(h).join(',')}] status=${h.status}`;
  }
  if (verdict !== 'OK') ng++;
  console.log(
    `${verdict}\t${p.label}\t応答 ${p.status}\t期待 ${p.expectUserId === null ? '入らない' : '入る'}\t${note}`,
  );
}

const rejected = rows.filter((r) => r.msg === 'request rejected');
const withUid = rejected.filter((r) => Object.prototype.hasOwnProperty.call(r, 'userId'));
const errors = rows.filter(
  (r) => (typeof r.level === 'number' && r.level >= 50) || r.msg === 'unexpected error',
);
console.log('--- 全体');
console.log(
  `request rejected の行：${rejected.length}（userId あり ${withUid.length}・なし ${rejected.length - withUid.length}）`,
);
console.log(`水準 error 以上・unexpected error の行：${errors.length}`);
for (const e of errors)
  console.log(`  level=${e.level} msg=${e.msg} keys=[${Object.keys(e).join(',')}]`);
console.log(
  `userId のあるすべての行のキー：${[...new Set(withUid.flatMap((r) => Object.keys(r)))].join(',')}`,
);
console.log(
  ng === 0 && errors.length === 0
    ? '判定：合格'
    : `判定：不合格（突き合わせの NG ${ng}・error ${errors.length}）`,
);
process.exit(ng === 0 && errors.length === 0 ? 0 : 1);
