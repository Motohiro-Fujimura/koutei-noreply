import { describe, expect, it } from 'vitest';
import { MAX_LENGTH } from '@app/shared';
import {
  memberCandidates,
  memoOverflowErrors,
  memoWithOrigin,
  originMemoLines,
  unmappedNames,
} from './import-model.js';
import type { ImportRowData, StoredSummary } from './validate.js';

const row = (v: Partial<ImportRowData> = {}): ImportRowData => ({
  category: '新規開発',
  project: 'A',
  process: null,
  name: 'T',
  status: '未対応',
  plannedStartDate: null,
  plannedEndDate: null,
  plannedHours: null,
  actualHours: null,
  plannedAssignee: null,
  actualAssignee: null,
  actualStartAt: null,
  actualEndAt: null,
  progress: 0,
  memo: null,
  ...v,
});

describe('未設定の担当者名のメモへの追記（REQ-050）', () => {
  it('未設定（null）の名前だけ、予定→実の順で、改行区切りで追記する', () => {
    const r = row({ plannedAssignee: '担当者Z', actualAssignee: '担当者Y', memo: '元のメモ' });
    const mapping = { 担当者Z: null, 担当者Y: null };
    expect(originMemoLines(r, mapping)).toEqual([
      '移行元の予定担当者：担当者Z',
      '移行元の実担当者：担当者Y',
    ]);
    expect(memoWithOrigin(r, mapping)).toBe(
      '元のメモ\n移行元の予定担当者：担当者Z\n移行元の実担当者：担当者Y',
    );
  });

  it('メモが空なら追記だけ。登録ユーザーを選んだ名前・自動で一致した名前（対応づけにない）は追記しない', () => {
    const r = row({ plannedAssignee: '担当者Z', actualAssignee: '山田太郎' });
    expect(memoWithOrigin(r, { 担当者Z: null })).toBe('移行元の予定担当者：担当者Z');
    expect(memoWithOrigin(r, { 担当者Z: 'u-1' })).toBeNull();
    expect(memoWithOrigin(row({ memo: 'x' }), {})).toBe('x');
  });

  it('予定と実が同じ名前なら 2 行（予定・実）追記する', () => {
    const r = row({ plannedAssignee: 'Z', actualAssignee: 'Z' });
    expect(memoWithOrigin(r, { Z: null })).toBe('移行元の予定担当者：Z\n移行元の実担当者：Z');
  });

  it('prototype のキー名（constructor など）の名前でも、対応づけにあるものだけを数える', () => {
    const r = row({ plannedAssignee: 'constructor' });
    expect(originMemoLines(r, {})).toEqual([]);
    expect(originMemoLines(r, { constructor: null })).toEqual(['移行元の予定担当者：constructor']);
  });

  it('追記後に 2,000 文字を超える行は IMPORT_MEMO_OVERFLOW（切り捨てない）。ちょうど 2,000 は通る', () => {
    const prefix = '移行元の予定担当者：Z';
    const room = MAX_LENGTH.memo - (prefix.length + 1); // 元のメモ + 改行 + 追記の行
    const exact = row({ plannedAssignee: 'Z', memo: 'あ'.repeat(room) });
    const over = row({ plannedAssignee: 'Z', memo: 'あ'.repeat(room + 1) });
    const errors = memoOverflowErrors(
      [
        { rowNo: 3, sourceNo: '1', data: exact },
        { rowNo: 4, sourceNo: '2', data: over },
      ],
      { Z: null },
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ row: 4, no: '2', code: 'IMPORT_MEMO_OVERFLOW' });
    // 登録ユーザーを選べば追記されないので通る。
    expect(memoOverflowErrors([{ rowNo: 4, sourceNo: '2', data: over }], { Z: 'u-1' })).toEqual([]);
  });
});

const summary: StoredSummary = {
  newProjects: [{ name: '新A', categoryName: '新規開発', taskCount: 2 }],
  newCategories: [],
  newProcesses: [],
  existingProjects: [{ id: 'p-1', name: '既存', taskCount: 1 }],
  unmatchedAssignees: [
    { sourceName: '担当者Z', plannedRowCount: 1, actualRowCount: 0, projectNames: ['新A', '既存'] },
    { sourceName: '担当者Y', plannedRowCount: 1, actualRowCount: 0, projectNames: ['既存'] },
  ],
  matchedAssignees: [
    {
      userId: 'u-yamada',
      normalizedName: '山田太郎',
      displayName: '山田太郎',
      projectNames: ['新A', '既存'],
    },
    {
      userId: 'u-admin',
      normalizedName: '管理者',
      displayName: '管理者',
      projectNames: ['新A', '既存'],
    },
  ],
};

describe('対応づけの完了・追加するメンバー（P-5）', () => {
  it('指定のない（対応づけにない）一致しない名前を返す', () => {
    expect(unmappedNames(summary, {})).toEqual(['担当者Z', '担当者Y']);
    expect(unmappedNames(summary, { 担当者Z: null })).toEqual(['担当者Y']);
    expect(unmappedNames(summary, { 担当者Z: null, 担当者Y: 'u-1' })).toEqual([]);
  });

  it('メンバー候補：自動一致と対応づけで選んだ利用者 × プロジェクト。取り込む管理者は新しいプロジェクトでは除く', () => {
    const names = new Map([
      ['u-sato', '佐藤花子'],
      ['u-admin', '管理者'],
    ]);
    const c = memberCandidates(
      summary,
      { 担当者Z: 'u-sato', 担当者Y: null },
      (id) => names.get(id),
      'u-admin',
      new Set(['新A']),
    );
    expect(c.map((x) => `${x.userId}@${x.projectName}`)).toEqual([
      'u-yamada@新A',
      'u-yamada@既存',
      'u-admin@既存', // 既存のプロジェクトでは、管理者もメンバーかを確かめる必要がある
      'u-sato@新A',
      'u-sato@既存',
    ]);
    expect(c.find((x) => x.userId === 'u-sato')?.displayName).toBe('佐藤花子');
  });

  it('対応づけで選んだ利用者が引けなければ（無効になった等）候補にしない', () => {
    const c = memberCandidates(
      { ...summary, matchedAssignees: [] },
      { 担当者Z: 'u-gone' },
      () => undefined,
      'u-admin',
      new Set(),
    );
    expect(c).toEqual([]);
  });
});
