import type { DashboardProject } from './types';

const MD_HM = new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo',
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** `11/14 10:32`（日本時間。セキュリティのお知らせの時刻） */
export function formatMonthDayTime(iso: string): string {
  const p = Object.fromEntries(MD_HM.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const hour = p['hour'] === '24' ? '00' : p['hour'];
  return `${p['month']}/${p['day']} ${hour}:${p['minute']}`;
}

/**
 * 状態別の件数（全体）：プロジェクトごとの `statusCounts` を状態 ID で合算する。
 * 順は、最初に現れた順（API は有効な状態を設定順に返す）。件数 0 の状態も残す。
 */
export function sumStatusCounts(
  projects: readonly DashboardProject[],
): { statusId: string; statusName: string; count: number }[] {
  const out = new Map<string, { statusId: string; statusName: string; count: number }>();
  for (const p of projects) {
    for (const s of p.statusCounts) {
      const cur = out.get(s.statusId);
      if (cur) cur.count += s.count;
      else out.set(s.statusId, { ...s });
    }
  }
  return [...out.values()];
}

export type ProjectSort = 'name' | 'progress';

/** プロジェクトの並び：名前順（既定。日本語の照合）／進捗率の低い順（タスクなし＝null は末尾） */
export function sortProjects(
  projects: readonly DashboardProject[],
  sort: ProjectSort,
): DashboardProject[] {
  const byName = (a: DashboardProject, b: DashboardProject) => a.name.localeCompare(b.name, 'ja');
  return [...projects].sort((a, b) => {
    if (sort === 'progress') {
      const pa = a.progressPercent ?? Number.POSITIVE_INFINITY;
      const pb = b.progressPercent ?? Number.POSITIVE_INFINITY;
      if (pa !== pb) return pa - pb;
    }
    return byName(a, b);
  });
}
