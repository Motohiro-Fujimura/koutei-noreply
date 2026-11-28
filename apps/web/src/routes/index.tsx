import {
  createBrowserRouter,
  createMemoryRouter,
  type InitialEntry,
  type RouteObject,
} from 'react-router';
import { ErrorDisplay } from '../components/ErrorDisplay';
import { SiteFooter } from '../components/SiteFooter';
import {
  CsvImportPage,
  DashboardPage,
  GanttPage,
  KanbanPage,
  LoginPage,
  MfaEnrollPage,
  MfaVerifyPage,
  NoticeAdminPage,
  PasswordChangePage,
  ProjectDetailPage,
  ProjectHistoryPage,
  ProjectListPage,
  SettingsPage,
  TaskDetailPage,
  TaskListPage,
  UserAdminPage,
} from '../pages';
import { TaskViewsLayout } from '../features/tasks/TaskViewsLayout';
import { AdminGate, PublicLayout, SessionLayout } from './layouts';
import { RouteError } from './RouteError';

/**
 * 画面の URL 一覧（SCR-01〜16・SCR-E）。
 * 設計に URL の明記があるのは /tasks/:id・/tasks/new・/projects/new・/admin/csv-import/:importId だけで、
 * 他は本書で決めた（実装メモ 5章に記録）。
 */
export const routes: RouteObject[] = [
  {
    errorElement: <RouteError />,
    children: [
      {
        element: <PublicLayout />,
        children: [{ path: '/login', element: <LoginPage /> }],
      },
      {
        // SCR-02：第二要素の確認（制限状態のみ）
        element: <SessionLayout allow={['mfa_verification_required']} />,
        children: [{ path: '/login/mfa', element: <MfaVerifyPage /> }],
      },
      {
        // SCR-03：第二要素の登録（制限状態のみ）
        element: <SessionLayout allow={['mfa_enrollment_required']} />,
        children: [{ path: '/mfa/enroll', element: <MfaEnrollPage /> }],
      },
      {
        // SCR-04：初回の変更（制限状態）と任意の変更（通常）
        element: <SessionLayout allow={['password_change_required', 'ok']} />,
        children: [{ path: '/password', element: <PasswordChangePage /> }],
      },
      {
        element: <SessionLayout allow={['ok']} />,
        children: [
          {
            // SCR-06・07・08 と、その上の枠として開く SCR-09（設計 7.9.1）
            element: (
              <TaskViewsLayout
                list={<TaskListPage />}
                kanban={<KanbanPage />}
                gantt={<GanttPage />}
                dashboard={<DashboardPage />}
              />
            ),
            children: [
              { index: true },
              { path: '/tasks' },
              { path: '/kanban' },
              { path: '/gantt' },
              { path: '/tasks/new', element: <TaskDetailPage /> },
              { path: '/tasks/:id', element: <TaskDetailPage /> },
            ],
          },
          { path: '/projects', element: <ProjectListPage /> },
          { path: '/projects/new', element: <ProjectDetailPage /> },
          { path: '/projects/:id', element: <ProjectDetailPage /> },
          {
            // SCR-12 は管理者のみ。スマートフォンでも閲覧できる（設計 3章）。権限は API 側でも検査する。
            element: <AdminGate allowPhone />,
            children: [{ path: '/projects/:id/history', element: <ProjectHistoryPage /> }],
          },
          {
            // SCR-13〜16：管理者のみ・PC のみ
            element: <AdminGate />,
            children: [
              { path: '/admin/csv-import', element: <CsvImportPage /> },
              { path: '/admin/csv-import/:importId', element: <CsvImportPage /> },
              { path: '/admin/users', element: <UserAdminPage /> },
              { path: '/admin/settings', element: <SettingsPage /> },
              { path: '/admin/notices', element: <NoticeAdminPage /> },
            ],
          },
          { path: '*', element: <ErrorDisplay kind="notFound" /> },
        ],
      },
      {
        // シェルのない「見つかりません」（ログイン前など）。共通のフッターを出す（設計 5.1.1・7.17）
        path: '*',
        element: (
          <>
            <ErrorDisplay kind="notFound" />
            <SiteFooter center />
          </>
        ),
      },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}

export function createTestRouter(initialEntries: InitialEntry[]) {
  return createMemoryRouter(routes, { initialEntries });
}
