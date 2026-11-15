// SEC-018 の確認のうち、jsdom で言えること。
// SVAR Gantt は実測の幅・高さで目盛りを作るため jsdom では描画できない（幅 null で例外。試作で確認）。
// 実ブラウザでの「HTML を含む名前が文字として出る」確認は scripts/checks.mjs（Playwright）で行う。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addDays, TODAY, type Dataset } from './data';
import { toGanttTasks } from './mapping';

const evil = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
const data: Dataset = {
  projects: [{ id: 1, name: 'P' }],
  processes: [{ id: 101, projectId: 1, name: '工程A' }],
  tasks: [
    {
      id: 1,
      name: evil,
      projectId: 1,
      processId: 101,
      start: addDays(TODAY, 0),
      end: addDays(TODAY, 3),
      progress: 10,
      status: 'doing',
      assignee: 'A',
    },
  ],
};

describe('SEC-018（データ層・ソース）', () => {
  it('名前は加工せずそのまま部品に渡る（エスケープは描画側の責務）', () => {
    const t = toGanttTasks(data, { hideDone: false }).tasks.find((x) => x.id === 1)!;
    expect(t.text).toBe(evil);
  });
  it('試作のソースに生 HTML の挿入がない', () => {
    for (const f of ['GanttView.tsx', 'a11y.ts', 'TodayLine.tsx', 'main.tsx']) {
      const src = readFileSync(join(process.cwd(), 'src', f), 'utf8');
      expect(src).not.toMatch(
        /dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write/,
      );
    }
  });
});
