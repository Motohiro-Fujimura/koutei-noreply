/** プロジェクトの表示の整形（設計 5.12：日付は yyyy/mm/dd）。 */
export function slashDate(date: string): string {
  return date.replace(/-/g, '/');
}

/** 期間：`2026/04/01〜12/28`（同じ年なら終了日の年を省く）。どちらもなければ null。 */
export function formatPeriod(start: string | null, end: string | null): string | null {
  if (!start && !end) return null;
  if (start && end) {
    const sameYear = start.slice(0, 4) === end.slice(0, 4);
    return `${slashDate(start)}〜${sameYear ? slashDate(end).slice(5) : slashDate(end)}`;
  }
  if (start) return `${slashDate(start)}〜`;
  return `〜${slashDate(end as string)}`;
}
