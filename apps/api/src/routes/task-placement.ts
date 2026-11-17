/**
 * かんばんの列内の順序キーの決定（データ編 2.9。DES-065）。DB を読む部分。純粋な部分は task-order.ts。
 *
 *  - 並べる範囲は「状態」ごとの1列（プロジェクトをまたぐ。全員共通）。論理削除済みのタスクは含めない。
 *  - 新規・状態の変更は列の末尾。ドラッグは前後のカードの間。
 *  - キーを作れない（前後が同じ・64文字超）ときは、その列の全カードを均等に振り直す。振り直しは版番号・
 *    updated_*（最終更新者・日時）を変えず、変更番号だけが付く（他の利用者の画面が取り直す）。
 *  - 前後のカードの「次・前のカード」は、利用者の閲覧の範囲に関係なく全体の並びで探す（見えないプロジェクトの
 *    カードを飛び越えて入れても、全員共通の並びが保たれる）。
 *  - 「すでにその位置か」の判定だけは、呼び出した人に見える範囲（`visibleTo`）の並びで決める（見えないカードの
 *    有無が、版番号が上がるかどうかで漏れないように。SEC-081）。
 *  - 同じキーの衝突は許す（`(sort_key, id)` で順序は決まる）。
 *  - 呼び出しは書き込みトランザクション（直列化のロックの中）に限る。
 */
import { Prisma } from '../generated/prisma/client.js';
import type { Db } from '../auth/sessions.js';
import { evenKeys, keyBetween, keysAfter, rebalanceWithInsert } from './task-order.js';

/** 「動かすカードがない」（登録）ときに、自分を除く条件へ渡す存在しない ID。 */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

export type Anchor =
  | { kind: 'end' }
  /** 直前（その下に入る）のカード。 */
  | {
      kind: 'after';
      id: string;
      key: string;
      /** 直後も指定されたとき（「すでにその位置か」の判定だけに使う。挿入は直前の次）。 */
      before?: KeyRow | undefined;
    }
  /** 直後（その上に入る）のカード。 */
  | { kind: 'before'; id: string; key: string };

interface KeyRow {
  id: string;
  key: string;
}

/** 呼び出した人に見えるタスクだけにする条件（管理者・範囲を絞らない呼び出しは空）。 */
function visibleSql(visibleTo: string | undefined): Prisma.Sql {
  return visibleTo === undefined
    ? Prisma.empty
    : Prisma.sql`AND EXISTS (
        SELECT 1 FROM project_members pm
         WHERE pm.project_id = tasks.project_id AND pm.user_id = ${visibleTo}::uuid AND pm.deleted_at IS NULL)`;
}

/** 列の中で、基準より後ろ（または前）の最初のカード（動かすカードを除く）。 */
async function neighborRow(
  db: Db,
  p: {
    statusId: string;
    selfId: string;
    from: KeyRow;
    direction: 'next' | 'prev';
    visibleTo?: string | undefined;
  },
): Promise<KeyRow | null> {
  const scope = visibleSql(p.visibleTo);
  const rows =
    p.direction === 'next'
      ? await db.$queryRaw<KeyRow[]>`
          SELECT id, sort_key AS key FROM tasks
           WHERE status_id = ${p.statusId}::uuid AND deleted_at IS NULL AND id <> ${p.selfId}::uuid ${scope}
             AND (sort_key COLLATE "C", id) > (${p.from.key}::text COLLATE "C", ${p.from.id}::uuid)
           ORDER BY sort_key COLLATE "C", id LIMIT 1`
      : await db.$queryRaw<KeyRow[]>`
          SELECT id, sort_key AS key FROM tasks
           WHERE status_id = ${p.statusId}::uuid AND deleted_at IS NULL AND id <> ${p.selfId}::uuid ${scope}
             AND (sort_key COLLATE "C", id) < (${p.from.key}::text COLLATE "C", ${p.from.id}::uuid)
           ORDER BY sort_key COLLATE "C" DESC, id DESC LIMIT 1`;
  return rows[0] ?? null;
}

/** 列の最後のカード（動かすカードを除く）。 */
async function lastRow(
  db: Db,
  statusId: string,
  selfId: string,
  visibleTo?: string,
): Promise<KeyRow | null> {
  const scope = visibleSql(visibleTo);
  const rows = await db.$queryRaw<KeyRow[]>`
    SELECT id, sort_key AS key FROM tasks
     WHERE status_id = ${statusId}::uuid AND deleted_at IS NULL AND id <> ${selfId}::uuid ${scope}
     ORDER BY sort_key COLLATE "C" DESC, id DESC LIMIT 1`;
  return rows[0] ?? null;
}

/** 列の全カード（動かすカードを除く）を並び順で。振り直しのときだけ読む。 */
async function columnRows(db: Db, statusId: string, selfId: string): Promise<{ id: string }[]> {
  return db.$queryRaw<{ id: string }[]>`
    SELECT id FROM tasks
     WHERE status_id = ${statusId}::uuid AND deleted_at IS NULL AND id <> ${selfId}::uuid
     ORDER BY sort_key COLLATE "C", id`;
}

/** 振り直し：他のカードのキーを1文で更新する（版番号・最終更新者・日時は変えない。変更番号はトリガーが付ける）。 */
async function writeKeys(db: Db, rows: readonly { id: string; key: string }[]): Promise<void> {
  if (rows.length === 0) return;
  await db.$executeRaw`
    UPDATE tasks AS t SET sort_key = v.k
      FROM unnest(${rows.map((r) => r.id)}::uuid[], ${rows.map((r) => r.key)}::text[]) AS v(id, k)
     WHERE t.id = v.id`;
}

/** `(sort_key, id)` の並びでの比較（キーは ASCII なので、コード単位の比較が DB の COLLATE "C" と一致する）。 */
const precedes = (a: KeyRow, b: KeyRow): boolean =>
  a.key < b.key || (a.key === b.key && a.id < b.id);

/**
 * 呼び出した人に見える範囲の並びで、すでにその位置か（SEC-081）。
 * 直前・直後の両方があれば `after < 自分 < before`。片方だけなら、見える範囲の次（前）のカードとの間か。
 */
async function alreadyThere(
  db: Db,
  p: {
    statusId: string;
    selfId: string;
    anchor: Anchor;
    currentKey: string;
    visibleTo?: string | undefined;
  },
): Promise<boolean> {
  const self: KeyRow = { id: p.selfId, key: p.currentKey };
  const common = { statusId: p.statusId, selfId: p.selfId, visibleTo: p.visibleTo };
  const a = p.anchor;
  if (a.kind === 'end') {
    const last = await lastRow(db, p.statusId, p.selfId, p.visibleTo);
    return last === null || precedes(last, self);
  }
  if (a.kind === 'after') {
    const from = { id: a.id, key: a.key };
    if (a.before !== undefined) return precedes(from, self) && precedes(self, a.before);
    const next = await neighborRow(db, { ...common, from, direction: 'next' });
    return precedes(from, self) && (next === null || precedes(self, next));
  }
  const from = { id: a.id, key: a.key };
  const prev = await neighborRow(db, { ...common, from, direction: 'prev' });
  return precedes(self, from) && (prev === null || precedes(prev, self));
}

/**
 * 動かすカード（selfId。登録なら null）が、状態 statusId の列の anchor の位置に入るときの順序キー。
 * 戻り値が null なら「いまの位置のまま」（同じ列で、すでにその位置にある）。currentKey は同じ列のときだけ渡す。
 * 他のカードのキーの振り直しが要るときは、ここで書いて（同じトランザクション）自分のキーだけを返す。
 */
export async function placeInColumn(
  db: Db,
  p: {
    statusId: string;
    selfId: string | null;
    anchor: Anchor;
    /** 同じ状態の列の中で動かすときの、いまのキー（位置が変わらないかの判定に使う）。 */
    currentKey?: string | undefined;
    /** 「すでにその位置か」の判定の範囲：この利用者に見えるカードだけで比べる（管理者は undefined）。 */
    visibleTo?: string | undefined;
  },
): Promise<string | null> {
  const selfId = p.selfId ?? NIL_UUID;
  let lower: KeyRow | null;
  let upper: KeyRow | null;
  /** 振り直しのとき、基準のカードの位置（動かすカードを除く列の中）から挿入位置を決める。 */
  let insertAfter: (ids: readonly string[]) => number;

  if (p.anchor.kind === 'end') {
    lower = await lastRow(db, p.statusId, selfId);
    upper = null;
    insertAfter = (ids) => ids.length;
  } else if (p.anchor.kind === 'after') {
    const a = { id: p.anchor.id, key: p.anchor.key };
    lower = a;
    upper = await neighborRow(db, { statusId: p.statusId, selfId, from: a, direction: 'next' });
    insertAfter = (ids) => ids.indexOf(a.id) + 1;
  } else {
    const b = { id: p.anchor.id, key: p.anchor.key };
    lower = await neighborRow(db, { statusId: p.statusId, selfId, from: b, direction: 'prev' });
    upper = b;
    insertAfter = (ids) => ids.indexOf(b.id);
  }

  if (
    p.currentKey !== undefined &&
    p.selfId !== null &&
    (await alreadyThere(db, { ...p, currentKey: p.currentKey, selfId: p.selfId }))
  ) {
    return null; // すでにその位置（版番号を上げる必要がない）
  }

  const key = keyBetween(lower?.key ?? null, upper?.key ?? null);
  if (key !== null) return key;

  // 作れない：列の全カードを均等に振り直す。
  const others = await columnRows(db, p.statusId, selfId);
  const index = insertAfter(others.map((o) => o.id));
  const plan = rebalanceWithInsert(others, index);
  await writeKeys(db, plan.others);
  return plan.self;
}

/**
 * 状態 statusId の列の末尾に並べる n 個のキー（昇順。CSV 取り込みの一括登録用）。
 * 末尾のキーから作れないとき（形式が不正・64 文字超）は、列の全カードを均等に振り直してから、その後ろのキーを返す。
 */
export async function keysAtEnd(db: Db, statusId: string, n: number): Promise<string[]> {
  const last = await lastRow(db, statusId, NIL_UUID);
  const keys = keysAfter(last?.key ?? null, n);
  if (keys !== null) return keys;
  const others = await columnRows(db, statusId, NIL_UUID);
  const even = evenKeys(others.length + n);
  await writeKeys(
    db,
    others.map((o, i) => ({ id: o.id, key: even[i] ?? '' })),
  );
  return even.slice(others.length);
}
