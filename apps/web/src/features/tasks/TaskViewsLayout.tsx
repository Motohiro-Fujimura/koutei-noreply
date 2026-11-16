import { useMemo, type ReactNode } from 'react';
import { Outlet, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useIsPhone } from '../../hooks/useIsPhone';
import { ViewParamsContext, type DetailState } from './viewContext';

/**
 * 一覧（SCR-06）・かんばん（SCR-07）と、その上の枠として開くタスク詳細（SCR-09）を、
 * 1つの親でつなぐ。詳細を開いても背景の画面は作り直さず、位置と絞り込みを保つ（設計 7.6.5）。
 * 詳細の URL を直接開いた場合・スマートフォンは、詳細だけを全画面で出す（7.9.1）。
 */
export function TaskViewsLayout({ list, kanban }: { list: ReactNode; kanban: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const phone = useIsPhone();
  const detail = location.pathname.startsWith('/tasks/');
  const state = (location.state ?? null) as DetailState | null;
  const view: 'tasks' | 'kanban' = detail
    ? (state?.background ?? 'tasks')
    : location.pathname === '/kanban'
      ? 'kanban'
      : 'tasks';
  const showBackground = !detail || (state?.background !== undefined && !phone);

  const bgParams = useMemo(
    () => (detail ? new URLSearchParams(state?.returnSearch ?? '') : params),
    [detail, state?.returnSearch, params],
  );

  const value = useMemo(
    () => ({
      params: bgParams,
      view,
      setParams: (next: URLSearchParams) => {
        if (detail) return; // 枠が開いている間は背景の絞り込みを変えない
        const search = next.toString();
        void navigate(
          { pathname: location.pathname, search: search ? `?${search}` : '' },
          { replace: true },
        );
      },
    }),
    [bgParams, view, detail, navigate, location.pathname],
  );

  return (
    <ViewParamsContext.Provider value={value}>
      {showBackground ? (view === 'kanban' ? kanban : list) : null}
      {detail ? <Outlet /> : null}
    </ViewParamsContext.Provider>
  );
}
