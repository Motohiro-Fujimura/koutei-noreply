import type { IApi, ITask } from '@svar-ui/react-gantt';
import { addDays, STATUS_LABEL, type Status } from './data';

const fmtMD = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;

function label(t: ITask): string {
  const st = STATUS_LABEL[(t['status'] as Status) ?? 'todo'];
  const over = String(t.type).endsWith('overdue') ? '、期限切れ' : '';
  if (t.type === 'summary') return `${t.text}。${fmtMD(t.start!)}〜${fmtMD(addDays(t.end!, -1))}`;
  return t['startUnset']
    ? `${t.text}。${st}。予定開始日が未設定、予定終了日 ${fmtMD(addDays(t.end!, -1))}${over}`
    : `${t.text}。${st}。${fmtMD(t.start!)}〜${fmtMD(addDays(t.end!, -1))}。進捗${t.progress ?? 0}%${over}`;
}

/**
 * SVAR の棒は tabindex=-1・役割なし・名前なしのため、設計 9章・DES-111 を満たすには
 * 試作のようにアプリ側で補う必要がある。
 *  1) 棒に tabindex=0・role=button・aria-label を付ける（仮想化で棒が出入りするので MutationObserver）
 *  2) キーボード編集：Space で編集に入る →（←→ 全体、Shift+←→ 終了日、Ctrl+←→ 開始日）→ Enter 確定／Esc 取消
 */
export function installBarA11y(
  api: IApi,
  host: HTMLElement,
  announce: (m: string) => void,
  readonly: boolean,
): () => void {
  const patch = () => {
    host.querySelectorAll<HTMLElement>('.wx-bar[data-id]').forEach((el) => {
      const t = api.getTask(Number(el.getAttribute('data-id'))) as ITask | undefined;
      if (!t) return;
      const text = label(t);
      if (el.getAttribute('aria-label') !== text) el.setAttribute('aria-label', text);
      if (el.getAttribute('role') !== 'button') el.setAttribute('role', 'button');
      if (el.getAttribute('tabindex') !== '0') el.setAttribute('tabindex', '0');
    });
  };
  const mo = new MutationObserver(patch);
  mo.observe(host, { childList: true, subtree: true });
  patch();

  let edit: { id: number; start: Date; end: Date; origStart: Date; origEnd: Date } | null = null;
  const apply = (progress: boolean) => {
    if (!edit) return;
    api.exec('update-task', {
      id: edit.id,
      task: { start: edit.start, end: edit.end },
      inProgress: progress,
    });
  };
  const onKey = (ev: KeyboardEvent) => {
    const bar = (ev.target as HTMLElement).closest?.('.wx-bar[data-id]') as HTMLElement | null;
    if (!bar) return;
    const id = Number(bar.getAttribute('data-id'));
    const t = api.getTask(id) as ITask | undefined;
    if (!t || t.type === 'summary') return;
    if (!edit) {
      if (ev.key === ' ' && !readonly) {
        ev.preventDefault();
        edit = { id, start: t.start!, end: t.end!, origStart: t.start!, origEnd: t.end! };
        announce(
          `${t.text}。${fmtMD(t.start!)}〜${fmtMD(addDays(t.end!, -1))}。編集中。矢印で日付を変えます。`,
        );
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        api.exec('select-task', { id });
      }
      return;
    }
    const d = ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowLeft' ? -1 : 0;
    if (d) {
      ev.preventDefault();
      if (ev.shiftKey) edit.end = addDays(edit.end, d);
      else if (ev.ctrlKey) edit.start = addDays(edit.start, d);
      else {
        edit.start = addDays(edit.start, d);
        edit.end = addDays(edit.end, d);
      }
      if (edit.start >= edit.end) {
        announce('予定開始日は予定終了日以前にしてください。');
        edit.start = t.start!;
        edit.end = t.end!;
        return;
      }
      apply(true);
      announce(`${fmtMD(edit.start)}〜${fmtMD(addDays(edit.end, -1))}`);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      apply(false);
      announce('確定しました。');
      edit = null;
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      edit.start = edit.origStart;
      edit.end = edit.origEnd;
      api.exec('update-task', { id, task: { start: edit.start, end: edit.end }, inProgress: true });
      announce('取り消しました。');
      edit = null;
    }
  };
  host.addEventListener('keydown', onKey, true);
  return () => {
    mo.disconnect();
    host.removeEventListener('keydown', onKey, true);
  };
}
