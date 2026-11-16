/**
 * SCR-09 の入力の模型（設計 7.9.3）。入力欄の値はすべて文字列で持ち（useValidatedForm）、
 * API との変換・検査・競合の比較をここに集める。
 */
import type { FieldErrors } from '../../lib/form';
import { messages } from '../../messages';
import { toHalfWidth } from './rules';
import type { Task } from './types';

export const TASK_KEYS = [
  'name',
  'projectId',
  'processId',
  'statusId',
  'plannedStartDate',
  'plannedEndDate',
  'plannedHours',
  'actualHours',
  'plannedAssigneeId',
  'actualAssigneeId',
  'actualStartAt',
  'actualEndAt',
  'progress',
  'memo',
] as const;
export type TaskKey = (typeof TASK_KEYS)[number];
export type TaskValues = Record<TaskKey, string>;

const t = messages.tasks.detail;

/** 文字数はコードポイントで数える（サーバーと同じ） */
const len = (s: string) => [...s].length;

/** ISO（+09:00 付き）→ `datetime-local` の値（日本時間の壁時計） */
export function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  if (iso.endsWith('+09:00')) return iso.slice(0, 16);
  const d = new Date(iso);
  const jst = new Date(d.getTime() + 9 * 3_600_000);
  return jst.toISOString().slice(0, 16);
}

export function fromLocalInput(value: string): string | null {
  return value === '' ? null : `${value.slice(0, 16)}:00+09:00`;
}

export function emptyTaskValues(init: Partial<TaskValues> = {}): TaskValues {
  return {
    name: '',
    projectId: '',
    processId: '',
    statusId: '',
    plannedStartDate: '',
    plannedEndDate: '',
    plannedHours: '',
    actualHours: '',
    plannedAssigneeId: '',
    actualAssigneeId: '',
    actualStartAt: '',
    actualEndAt: '',
    progress: '0',
    memo: '',
    ...init,
  };
}

export function toTaskValues(task: Task): TaskValues {
  return {
    name: task.name,
    projectId: task.project.id,
    processId: task.process?.id ?? '',
    statusId: task.status.id,
    plannedStartDate: task.plannedStartDate ?? '',
    plannedEndDate: task.plannedEndDate ?? '',
    plannedHours: task.plannedHours ?? '',
    actualHours: task.actualHours ?? '',
    plannedAssigneeId: task.plannedAssignee?.id ?? '',
    actualAssigneeId: task.actualAssignee?.id ?? '',
    actualStartAt: toLocalInput(task.actualStartAt),
    actualEndAt: toLocalInput(task.actualEndAt),
    progress: String(task.progress),
    memo: task.memo ?? '',
  };
}

const HOURS = /^\d{1,3}(\.\d{1,2})?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

function realDate(v: string): boolean {
  if (!DATE.test(v)) return false;
  const [y, m, d] = v.split('-').map(Number);
  const dt = new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === (m ?? 1) - 1 && dt.getUTCDate() === d;
}

function hoursError(v: string, label: string): string | undefined {
  const s = toHalfWidth(v);
  if (s === '') return undefined;
  if (HOURS.test(s)) return undefined;
  if (/^\d+\.\d{3,}$/.test(s)) return t.hoursScale(label);
  return t.hoursRange(label);
}

/** 入力の検査（画面の検査。サーバーも同じ条件で検査する） */
export function validateTask(
  values: TaskValues,
  opts: { isCreate: boolean },
): FieldErrors<TaskKey> {
  const e: FieldErrors<TaskKey> = {};
  const name = values.name.trim();
  if (name === '') e.name = t.required.name;
  else if (len(name) > 100) e.name = t.nameLong(len(name));
  if (opts.isCreate && values.projectId === '') e.projectId = t.required.project;
  if (values.statusId === '') e.statusId = t.required.status;

  const sd = values.plannedStartDate;
  const ed = values.plannedEndDate;
  if (sd !== '' && !realDate(sd)) e.plannedStartDate = t.badDate(t.label.plannedStartDate);
  if (ed !== '' && !realDate(ed)) e.plannedEndDate = t.badDate(t.label.plannedEndDate);
  if (!e.plannedStartDate && !e.plannedEndDate && sd !== '' && ed !== '' && sd > ed) {
    // 順序の誤りは開始日の欄に、終了日の欄にも同じ文を出す
    e.plannedStartDate = t.dateOrder;
    e.plannedEndDate = t.dateOrder;
  }

  const ph = hoursError(values.plannedHours, '予定工数');
  if (ph) e.plannedHours = ph;
  const ah = hoursError(values.actualHours, '実工数');
  if (ah) e.actualHours = ah;

  const as = values.actualStartAt;
  const ae = values.actualEndAt;
  if (as !== '' && !DATETIME.test(as)) e.actualStartAt = t.badStart;
  if (ae !== '' && !DATETIME.test(ae)) e.actualEndAt = t.badEnd;
  if (!e.actualStartAt && !e.actualEndAt && as !== '' && ae !== '' && ae < as) {
    e.actualEndAt = t.datetimeOrder;
  }

  const p = toHalfWidth(values.progress);
  if (p !== '' && (!/^\d+$/.test(p) || Number(p) > 100)) e.progress = t.progress;

  if (len(values.memo) > 2000) e.memo = t.memoLong(len(values.memo));
  return e;
}

/** 1つの項目の API の値（空は null。進捗率の空は 0） */
export function apiValue(key: TaskKey, v: string): string | number | null {
  switch (key) {
    case 'name':
      return v.trim();
    case 'plannedHours':
    case 'actualHours': {
      const s = toHalfWidth(v);
      return s === '' ? null : s;
    }
    case 'progress': {
      const s = toHalfWidth(v);
      return s === '' ? 0 : Number(s);
    }
    case 'actualStartAt':
    case 'actualEndAt':
      return fromLocalInput(v);
    case 'memo':
      return v === '' ? null : v;
    default:
      return v === '' ? null : v;
  }
}

/** PATCH の本文：変えた項目だけ＋版番号。プロジェクトは変えられないので送らない（RV2-001・設計 5.4） */
export function patchBody(
  values: TaskValues,
  changed: readonly TaskKey[],
  version: number,
): Record<string, unknown> {
  const body: Record<string, unknown> = { version };
  for (const k of changed) {
    if (k === 'projectId') continue;
    body[k] = apiValue(k, values[k]);
  }
  return body;
}

/** POST の本文：空の項目は省略（状態を省略すると先頭の状態になる） */
export function createBody(values: TaskValues): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const k of TASK_KEYS) {
    const v = apiValue(k, values[k]);
    if (v !== null && v !== '') body[k] = v;
  }
  return body;
}

/** サーバーの `errors[].field`（`plannedEndDate` など）→ 入力欄のキー */
export function fieldKeyOf(field: string | null): TaskKey | null {
  if (!field) return null;
  return (TASK_KEYS as readonly string[]).includes(field) ? (field as TaskKey) : null;
}

export function serverMessageOf(key: TaskKey, code: string, fallback: string): string {
  switch (code) {
    case 'REQUIRED':
      return key === 'name' ? t.required.name : fallback;
    case 'TOO_LONG':
      return fallback;
    case 'DATE_ORDER':
      return t.dateOrder;
    case 'DATETIME_ORDER':
      return t.datetimeOrder;
    case 'DECIMAL_SCALE':
      return t.hoursScale(key === 'actualHours' ? '実工数' : '予定工数');
    case 'OUT_OF_RANGE':
      return key === 'progress'
        ? t.progress
        : key === 'plannedHours' || key === 'actualHours'
          ? t.hoursRange(key === 'actualHours' ? '実工数' : '予定工数')
          : fallback;
    case 'INVALID_REFERENCE':
      return key === 'processId'
        ? t.badProcess
        : key === 'statusId'
          ? t.badStatus
          : key === 'projectId'
            ? t.required.project
            : fallback;
    case 'NOT_A_MEMBER':
    case 'USER_INACTIVE':
      return t.badAssignee;
    case 'INVALID_FORMAT':
      return key === 'actualStartAt'
        ? t.badStart
        : key === 'actualEndAt'
          ? t.badEnd
          : key === 'plannedStartDate' || key === 'plannedEndDate'
            ? t.badDate(t.label[key])
            : messages.common.invalidChars;
    default:
      return fallback;
  }
}

/** 競合の比較の表の行（最新と入力で値が違う項目だけ） */
export interface CompareRow {
  key: TaskKey;
  latest: string;
  mine: string;
  /** 利用者が変えた項目か（入力が、編集を始めた値と違う） */
  mineChanged: boolean;
  /** 他の人も変えた項目か（最新が、編集を始めた値と違う） */
  latestChanged: boolean;
  both: boolean;
  /** 採用の初期値：変えていない項目＝最新、変えた項目＝あなた、両方が変えた項目＝最新 */
  initial: 'latest' | 'mine';
}

/**
 * 比較のための正規化（RV3-017）。工数は半角にして小数2桁（「1.5」と「1.50」は同じ）、進捗率は半角の整数
 * （空は 0）。形が正しくない入力はそのまま（違う値として扱う）。
 */
export function normalizeForCompare(key: TaskKey, v: string): string {
  if (key === 'plannedHours' || key === 'actualHours') {
    const s = toHalfWidth(v);
    if (!HOURS.test(s)) return s;
    const [int = '0', frac = ''] = s.split('.');
    return `${Number(int)}.${frac.padEnd(2, '0')}`;
  }
  if (key === 'progress') {
    const s = toHalfWidth(v);
    if (s === '') return '0';
    return /^\d+$/.test(s) ? String(Number(s)) : s;
  }
  return v;
}

export function compareRows(
  mine: TaskValues,
  baseline: TaskValues,
  latest: TaskValues,
): CompareRow[] {
  const rows: CompareRow[] = [];
  for (const key of TASK_KEYS) {
    if (key === 'projectId') continue;
    const [nm, nb, nl] = [mine, baseline, latest].map((x) => normalizeForCompare(key, x[key]));
    if (nm === nl) continue;
    const mineChanged = nm !== nb;
    const latestChanged = nl !== nb;
    const both = mineChanged && latestChanged;
    rows.push({
      key,
      latest: latest[key],
      mine: mine[key],
      mineChanged,
      latestChanged,
      both,
      initial: mineChanged && !both ? 'mine' : 'latest',
    });
  }
  return rows;
}

/** 採用の選択から、読み込む入力を作る（選ばれなかった項目＝違いのない項目は入力のまま） */
export function adoptedValues(
  mine: TaskValues,
  latest: TaskValues,
  choice: Partial<Record<TaskKey, 'latest' | 'mine'>>,
  rows: readonly CompareRow[],
): TaskValues {
  const out = { ...mine };
  for (const r of rows) {
    out[r.key] = (choice[r.key] ?? r.initial) === 'latest' ? latest[r.key] : mine[r.key];
  }
  return out;
}
