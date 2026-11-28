import { AppDrawer } from '../components/AppDrawer';
import { Button, Group, Skeleton, Tabs } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { isApiError } from '../api/problem';
import { useSession } from '../api/session';
import { ErrorDisplay } from '../components/ErrorDisplay';
import { LoadErrorCard } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { HistoryList, historyTotal, useTaskHistory } from '../features/history/HistoryList';
import { fetchTask, projectsQuery, taskKey } from '../features/tasks/api';
import { isArchivedProject, useStatuses } from '../features/tasks/parts';
import { canDeleteTasks, canWriteTasks } from '../features/tasks/taskAccess';
import { TaskForm } from '../features/tasks/TaskForm';
import { emptyTaskValues, toTaskValues } from '../features/tasks/taskValues';
import type { Task } from '../features/tasks/types';
import { viewPath, type DetailState } from '../features/tasks/viewContext';
import { useIsPhone } from '../hooks/useIsPhone';
import { messages } from '../messages';
import { isUuid } from '../shared';

const t = messages.tasks.detail;

/**
 * SCR-09 タスク詳細・登録・編集（DES-009・DES-019・DES-125）。
 * PC で一覧・かんばんから開いたときは右の枠（幅 560px。外側のクリックでは閉じない）、
 * スマートフォン・URL の直接指定は全画面（設計 7.9.1）。編集では「内容」「変更履歴」のタブ（7.9.5。#39）。他の人が更新・削除したときは枠の上部に知らせる（5.3。`GET /sync` の取り直し）。
 */
export function TaskDetailPage() {
  const { id } = useParams();
  const isNew = id === undefined;
  const location = useLocation();
  const navigate = useNavigate();
  const phone = useIsPhone();
  const state = (location.state ?? null) as DetailState | null;
  const [search] = useSearchParams();
  const asDrawer = !phone && state?.background !== undefined;

  const closeTo = `${viewPath(state?.background ?? 'tasks')}${
    state?.returnSearch ? `?${state.returnSearch}` : ''
  }`;

  // 開いた元の要素へ焦点を戻す（設計 7.9.1）
  useEffect(() => {
    const el = document.activeElement;
    return () => {
      if (el instanceof HTMLElement && el.isConnected) el.focus();
    };
  }, []);

  const requestCloseRef = useRef<(() => void) | null>(null);
  const registerRequestClose = useCallback((fn: () => void) => {
    requestCloseRef.current = fn;
  }, []);
  const close = useCallback(() => void navigate(closeTo), [navigate, closeTo]);
  const requestClose = () => (requestCloseRef.current ?? close)();

  if (!isNew && !isUuid(id)) {
    // URL の ID が UUID でなければ API を呼ばずに 404（SEC-073）
    return <ErrorDisplay kind="notFound" />;
  }

  const title = isNew ? t.titleNew : t.titleEdit;
  const body = (
    <DetailBody
      key={id ?? 'new'}
      id={id}
      search={search}
      onClose={close}
      register={registerRequestClose}
    />
  );

  if (!asDrawer) {
    return (
      <section data-scr="SCR-09">
        <Group mb="md">
          <Button variant="default" onClick={requestClose}>
            ← {messages.error.back}
          </Button>
        </Group>
        <PageHeading title={title} />
        {body}
      </section>
    );
  }
  return (
    <AppDrawer
      opened
      onClose={requestClose}
      position="right"
      size={560}
      closeOnClickOutside={false}
      trapFocus
      returnFocus={false}
      title={
        <span id="task-panel-title" tabIndex={-1} data-autofocus>
          {title}
        </span>
      }
      closeButtonProps={{ 'aria-label': t.close }}
    >
      <div data-scr="SCR-09">{body}</div>
    </AppDrawer>
  );
}

function DetailBody({
  id,
  search,
  onClose,
  register,
}: {
  id: string | undefined;
  search: URLSearchParams;
  onClose: () => void;
  register: (fn: () => void) => void;
}) {
  const { data: session } = useSession();
  const role = session?.user.role;
  const { statuses, query: settings } = useStatuses();
  // プロジェクトの一覧は登録（選択肢）のときだけ使う。アーカイブ中かは、タスクの `project.isArchived` で判定する（RV3-018）
  const projects = useQuery({ ...projectsQuery, enabled: id === undefined });
  const history = useTaskHistory(id);
  const task = useQuery({
    queryKey: taskKey(id ?? ''),
    queryFn: ({ signal }) => fetchTask(id ?? '', signal),
    enabled: id !== undefined,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  // フォームの初期値は最初に取れた内容で固定する（入力中に取り直しで置き換えない）
  const [frozen, setFrozen] = useState<Task | undefined>(undefined);
  if (task.data && !frozen) setFrozen(task.data);

  const remoteGone = id !== undefined && isApiError(task.error) && task.error.status === 404;
  if (remoteGone && !frozen) {
    return <ErrorDisplay kind="notFound" />;
  }
  const failure =
    (id !== undefined && !frozen ? task.error : null) ?? settings.error ?? projects.error;
  if (failure) {
    return (
      <LoadErrorCard
        message={t.loadFailed}
        error={failure}
        onRetry={() => {
          void task.refetch();
          void settings.refetch();
          void projects.refetch();
        }}
      />
    );
  }
  const ready = settings.data && (id === undefined ? projects.data : frozen);
  if (!ready) {
    return (
      <div role="status" aria-busy="true" aria-label={t.loading}>
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} height={36} mb="sm" />
        ))}
      </div>
    );
  }

  const projectItems = projects.data?.items ?? [];
  const first = statuses[0]?.id ?? '';
  const wantStatus = search.get('status');
  const wantProject = search.get('project');
  const initial = frozen
    ? toTaskValues(frozen)
    : emptyTaskValues({
        statusId: statuses.some((s) => s.id === wantStatus) ? (wantStatus ?? first) : first,
        projectId: projectItems.some((p) => p.id === wantProject && !p.isArchived)
          ? (wantProject ?? '')
          : '',
      });
  const form = (
    <TaskForm
      key={frozen?.id ?? 'new'}
      task={frozen}
      initial={initial}
      projects={projectItems}
      canWrite={canWriteTasks(role)}
      canDelete={canDeleteTasks(role)}
      archived={frozen ? isArchivedProject(frozen.project) : false}
      onClose={onClose}
      registerRequestClose={register}
      remoteLatest={task.data}
      remoteGone={remoteGone}
    />
  );
  if (id === undefined) return form;
  // 編集：「内容」と「変更履歴」のタブ。内容は畳んでも作り直さない（入力を消さない）
  return (
    <Tabs defaultValue="detail" keepMounted>
      <Tabs.List aria-label={messages.history.tabsLabel} mb="sm">
        <Tabs.Tab value="detail">{messages.history.tabDetail}</Tabs.Tab>
        <Tabs.Tab value="history">{messages.history.tabHistory(historyTotal(history))}</Tabs.Tab>
      </Tabs.List>
      <Tabs.Panel value="detail">{form}</Tabs.Panel>
      <Tabs.Panel value="history">
        <HistoryList query={history} />
      </Tabs.Panel>
    </Tabs>
  );
}
