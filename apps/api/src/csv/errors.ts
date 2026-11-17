/**
 * 取り込みの行ごとのエラーの文言（API 5.4）。`message` は「{row}行目（No.{no}）：{項目}{理由}」の形（REQ-049）。
 * ファイル全体の問題（row なし）は理由だけ。`hint` は直し方を短く示す。
 */
import { MAX_LENGTH, type CsvRowError, type CsvRowErrorCode } from '@app/shared';

/** 項目名の後ろに続く理由（コードごと）。引数が要るものは関数。 */
const REASONS: Record<CsvRowErrorCode, (p: ReasonParams) => string> = {
  REQUIRED: () => 'が空です（必須です）',
  TOO_LONG: (p) => `が長すぎます（${p.max ?? 0}文字以内）`,
  DATE_INVALID: () => 'の形式が不正です（例：2026/9/30、2026-09-30、Excel の日付）',
  DATE_NO_YEAR: () =>
    'に年がありません。Excel の日付セルの表示形式を年を含む形に変えて保存し直してください',
  DATE_OUT_OF_RANGE: () => 'が範囲外です（2000〜2099年）',
  DATE_ORDER: () => 'は予定開始日以後の日付にしてください',
  DATETIME_INVALID: () => 'の形式が不正です（例：2026/9/15 9:00、2026-09-15 09:00）',
  DATETIME_ORDER: () => 'は開始日時以後にしてください',
  HOURS_INVALID: () => 'が数値ではありません',
  HOURS_RANGE: () => 'は0以上999.99以下にしてください',
  HOURS_SCALE: () => 'は小数第2位までです',
  PROGRESS_INVALID: () => 'は0〜100の整数にしてください',
  STATUS_UNKNOWN: (p) => `が設定にない値です（設定済み：${(p.statusNames ?? []).join('、')}）`,
  PROJECT_CATEGORY_CONFLICT: (p) => `同じ案件名で案件区分が異なります（${p.conflict ?? ''}）`,
  PROJECT_ARCHIVED_TARGET: () => 'のプロジェクトはアーカイブ中のため取り込めません',
  CSV_ROW_COLUMN_COUNT: () => '列の数が見出しより多いです',
  CSV_HEADER_NOT_FOUND: () =>
    '見出し行（「案件名」と「タスク」を含む行）が見つかりません。区切りがコンマか確認してください',
  CSV_REQUIRED_COLUMN_MISSING: () => '必須の見出し（案件区分・案件名・タスク）がありません',
  CSV_DUPLICATE_COLUMN: () => '同じ見出しの列が複数あります',
  CSV_FILE_UNREADABLE: () =>
    '文字コードを判定できません（UTF-8 または Shift_JIS の CSV を指定してください）',
  CSV_FILE_TYPE_UNSUPPORTED: () =>
    'Excel ファイル（.xlsx）は取り込めません。CSV で保存してから指定してください',
  CSV_TOO_MANY_ROWS: () => 'データ行が5,000行を超えています',
  CSV_MALFORMED: () => 'CSV の形式が不正です（引用符が閉じていないなど）',
  CSV_TIMEOUT: () => '解析に時間がかかりすぎました。行数を減らして分けて取り込んでください',
  CSV_TOO_MANY_COLUMNS: (p) =>
    `列の数が多すぎます（1行あたり ${p.max ?? 0} 列まで）。区切りがコンマか、余分な列がないか確認してください`,
  TEXT_INVALID_CHAR: () =>
    'に使えない文字（セルの中の改行・制御文字・見えない文字〔文字の向きを変える記号・幅のない文字など〕）が含まれています',
  IMPORT_MAPPING_INCOMPLETE: () =>
    'の対応づけが済んでいません（登録ユーザーを選ぶか、未設定にしてください）',
  IMPORT_MEMO_OVERFLOW: (p) =>
    `が ${MAX_LENGTH.memo} 文字を超えます（移行元の担当者名を追記すると ${p.length ?? 0} 文字）`,
};

/** 直し方（短く）。 */
const HINTS: Partial<Record<CsvRowErrorCode, string>> = {
  REQUIRED: '値を入力してください',
  TOO_LONG: '文字数を減らしてください',
  DATE_INVALID: '2026/9/30 または 2026-09-30 の形にしてください',
  DATE_NO_YEAR: 'Excel の日付セルの表示形式を年を含む形に変えて保存し直してください',
  DATE_OUT_OF_RANGE: '2000〜2099年の日付にしてください',
  DATE_ORDER: '予定納期を予定開始日以後にしてください',
  DATETIME_INVALID: '2026/9/15 9:00 または 2026-09-15 09:00 の形にしてください',
  DATETIME_ORDER: '終了日時を開始日時以後にしてください',
  HOURS_INVALID: '数字だけで入力してください（例：8、1.5）',
  HOURS_RANGE: '0〜999.99の範囲にしてください',
  HOURS_SCALE: '小数点以下を2桁までにしてください',
  PROGRESS_INVALID: '0〜100の整数（%記号なし）にしてください',
  STATUS_UNKNOWN: '設定済みの状態名と同じにするか、空にしてください（空は先頭の状態）',
  PROJECT_CATEGORY_CONFLICT: '同じ案件名の行は案件区分をそろえてください',
  PROJECT_ARCHIVED_TARGET: 'プロジェクトを復元するか、別の案件名にしてください',
  CSV_ROW_COLUMN_COUNT: '余分な列を削除してください',
  TEXT_INVALID_CHAR:
    '改行を除いて1行にし、見えない文字を消してください（改行を使えるのはメモだけです）',
  IMPORT_MEMO_OVERFLOW: '登録ユーザーを選ぶか、CSV のメモを短くして再度アップロードしてください',
  CSV_TOO_MANY_COLUMNS:
    '余分な列を削除してください（Excel で空の列を選んで削除し、保存し直します）',
  CSV_MALFORMED: '二重引用符（"）の閉じ忘れ・途中の引用符がないか確認してください',
};

export interface ReasonParams {
  max?: number;
  statusNames?: readonly string[];
  /** PROJECT_CATEGORY_CONFLICT の（…）の中身。 */
  conflict?: string;
  length?: number;
}

export interface RowErrorInput {
  /** レコード番号（Excel の行番号）。ファイル全体の問題は null。 */
  row: number | null;
  /** CSV の「No.」。 */
  no: string | null;
  /** 見出し名（項目）。 */
  field: string | null;
  /** セルの元の値（先頭 100 文字）。 */
  value: string | null;
  code: CsvRowErrorCode;
  params?: ReasonParams;
}

/** セルの元の値は先頭 100 文字（コードポイント）だけをエラーに載せる（応答を大きくしない）。 */
function clip(value: string | null): string | null {
  if (value === null) return null;
  // 5MB の 1 セルを全部コードポイントに分けない（先頭 100 文字は、多くても 200 UTF-16 単位の中にある）。
  const head = value.length > 200 ? value.slice(0, 200) : value;
  const chars = Array.from(head);
  return head === value && chars.length <= 100 ? value : chars.slice(0, 100).join('');
}

export function makeRowError(e: RowErrorInput): CsvRowError {
  const reason = REASONS[e.code](e.params ?? {});
  // 行のないものは理由だけ。行があるものは「N行目（No.x）：項目 + 理由」。
  const where =
    e.row === null ? '' : `${e.row}行目${e.no === null || e.no === '' ? '' : `（No.${e.no}）`}：`;
  const needsField =
    e.field !== null && !e.code.startsWith('CSV_') && e.code !== 'PROJECT_CATEGORY_CONFLICT';
  const message = `${where}${needsField ? e.field : ''}${reason}`;
  const hint = HINTS[e.code];
  return {
    row: e.row,
    no: e.no,
    field: e.field,
    value: clip(e.value),
    code: e.code,
    message,
    ...(hint === undefined ? {} : { hint }),
  };
}
