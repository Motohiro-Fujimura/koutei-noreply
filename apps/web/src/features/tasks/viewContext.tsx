import { createContext, useContext } from 'react';
import { useNavigate } from 'react-router';

/**
 * 一覧・かんばん・詳細の3つの画面で、絞り込みの状態（URL の検索文字列）を共有する仕組み（設計 5.9・7.9.1）。
 * 詳細（/tasks/:id）を一覧・かんばんの上の枠として開くとき、背景の画面は開いた元の検索文字列
 * （`returnSearch`）で描画し続ける。詳細の URL 自体には絞り込みを持たない（`/tasks/new?status=…&project=…` の初期値と混ざらないように）。
 */
export interface ViewParamsValue {
  params: URLSearchParams;
  setParams: (next: URLSearchParams) => void;
  /** 背景の画面（詳細が開いているとき）。開いていなければ現在の画面 */
  view: ViewName;
}

/** 詳細（SCR-09）の背景になる画面 */
export type ViewName = 'tasks' | 'kanban' | 'gantt' | 'dashboard';

/** 画面の URL の道筋（ダッシュボードは /） */
export const viewPath = (view: ViewName): string => (view === 'dashboard' ? '/' : `/${view}`);

export const ViewParamsContext = createContext<ViewParamsValue | null>(null);

export function useViewParams(): ViewParamsValue {
  const v = useContext(ViewParamsContext);
  if (!v) throw new Error('ViewParamsContext の外で使われています');
  return v;
}

export interface DetailState {
  background?: ViewName;
  returnSearch?: string;
}

/** タスクの詳細・登録を開く（PC は右の枠、スマートフォンは全画面）。 */
export function useOpenTask() {
  const navigate = useNavigate();
  const { params, view } = useViewParams();
  const state: DetailState = { background: view, returnSearch: params.toString() };
  const search = params.toString();
  return {
    open: (id: string) => void navigate(`/tasks/${encodeURIComponent(id)}`, { state }),
    create: (init: { statusId?: string; projectId?: string } = {}) => {
      const q = new URLSearchParams();
      if (init.statusId) q.set('status', init.statusId);
      if (init.projectId) q.set('project', init.projectId);
      const qs = q.toString();
      void navigate(`/tasks/new${qs ? `?${qs}` : ''}`, { state });
    },
    returnTo: `${viewPath(view)}${search ? `?${search}` : ''}`,
  };
}
