import { Alert, Badge, Button, Group, Tabs, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { apiFetch, apiPath } from '../api/client';
import { isApiError, type ApiError } from '../api/problem';
import { useSession } from '../api/session';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConflictDialog } from '../components/ConflictDialog';
import { ErrorDisplay, errorKindFromError } from '../components/ErrorDisplay';
import { FormAlert } from '../components/FormAlert';
import { LoadErrorCard, LoadingRows } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { MembersPanel, membersQuery } from '../features/projects/MembersPanel';
import { ProcessesPanel, processesQuery } from '../features/projects/ProcessesPanel';
import { ProjectInfoForm, projectKey } from '../features/projects/ProjectInfoForm';
import { settingsQuery } from '../features/settings/api';
import { useIsPhone } from '../hooks/useIsPhone';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import { can } from '../lib/access';
import { messages } from '../messages';
import { isUuid, type Project } from '../shared';

const m = messages.projects.detail;

/** 作成（/projects/new）。管理者のみ。基本情報の欄だけの画面。 */
function ProjectCreate() {
  const settings = useQuery(settingsQuery);
  return (
    <section data-scr="SCR-11">
      <PageHeading title={m.newTitle} />
      {settings.isPending ? (
        <LoadingRows label={messages.loading} rows={3} />
      ) : settings.isError && !settings.data ? (
        <LoadErrorCard
          message={m.loadFailed}
          error={settings.error}
          onRetry={() => void settings.refetch()}
        />
      ) : (
        <ProjectInfoForm
          categories={settings.data?.categories ?? []}
          readOnly={false}
          isAdmin
          onRefetch={() => Promise.resolve(undefined)}
        />
      )}
    </section>
  );
}

function ProjectView({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const { data: session } = useSession();
  // 編集・メンバー・工程の操作は、権限表の #22（プロジェクトの編集）が開かれているロール（RV2-013）
  const isAdmin = can(session?.user.role, 22);
  const phone = useIsPhone();

  const project = useQuery({
    queryKey: projectKey(id),
    queryFn: ({ signal }) => apiFetch<Project>(apiPath`/projects/${id}`, { signal }),
  });
  const settings = useQuery(settingsQuery);
  const members = useQuery(membersQuery(id));
  const processes = useQuery(processesQuery(id));

  const [error, setError] = useState<ErrorText | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<{ error: ApiError; operation: string } | null>(null);

  if (project.isPending) {
    return (
      <section data-scr="SCR-11">
        <LoadingRows label={m.loading} />
      </section>
    );
  }
  if (project.isError && !project.data) {
    // 参照できない（メンバーでない）・存在しない＝404、権限＝403 は SCR-E（設計 6.1・7.11）
    const kind = errorKindFromError(project.error);
    if (kind === 'notFound' || kind === 'forbidden') return <ErrorDisplay kind={kind} />;
    return (
      <section data-scr="SCR-11">
        <LoadErrorCard
          message={m.loadFailed}
          error={project.error}
          onRetry={() => void project.refetch()}
        />
      </section>
    );
  }
  const p = project.data;

  const archived = p.isArchived;
  const editable = isAdmin && !phone && !archived;

  const refetchProject = async () => {
    const res = await project.refetch();
    return res.data;
  };

  const act = async (kind: 'archive' | 'restore') => {
    setBusy(true);
    setError(null);
    try {
      const saved = await apiFetch<Project>(apiPath`/projects/${p.id}/${kind}`, {
        method: 'POST',
        body: { version: p.version },
      });
      queryClient.setQueryData(projectKey(p.id), saved);
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      setArchiving(false);
      notifications.show({
        message: kind === 'archive' ? m.archivedDone : m.restored,
        color: 'green',
      });
    } catch (e) {
      setArchiving(false);
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        setConflict({ error: e, operation: kind === 'archive' ? m.archiveOp : m.restoreOp });
      } else setError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  };

  const categories = settings.data?.categories ?? [];
  const info = (
    <ProjectInfoForm
      key={p.id}
      project={p}
      categories={categories}
      readOnly={!editable}
      isAdmin={isAdmin}
      onRefetch={refetchProject}
    />
  );
  const membersPanel = (
    <MembersPanel projectId={p.id} isAdmin={isAdmin} editable={editable} archived={archived} />
  );
  const processesPanel = (
    <ProcessesPanel projectId={p.id} editable={editable} archived={archived} isAdmin={isAdmin} />
  );

  const memberCount = members.data ? String(members.data.items.length) : '…';
  const processCount = processes.data ? String(processes.data.items.length) : '…';

  return (
    <section data-scr="SCR-11">
      <Group justify="space-between" align="flex-start" mb="sm">
        <Group gap="sm" align="center">
          <PageHeading title={p.name} />
          {archived ? <Badge variant="outline">{m.archivedBadge}</Badge> : null}
        </Group>
        <Group gap="sm">
          <Button component={Link} to={`/tasks?project=${p.id}`} variant="default">
            {m.tasks}
          </Button>
          {isAdmin ? (
            <Button component={Link} to={`/projects/${p.id}/history`} variant="default">
              {m.history}
            </Button>
          ) : null}
          {isAdmin && !phone && !archived ? (
            <Button variant="default" color="red" onClick={() => setArchiving(true)}>
              {m.archive}
            </Button>
          ) : null}
        </Group>
      </Group>

      <FormAlert tone="error" error={error} />
      {archived ? (
        <Alert color="yellow" role="status" mb="md" title={m.archivedBanner}>
          {isAdmin && !phone ? (
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => void act('restore')}
              loading={busy}
              loaderProps={{ size: 'xs' }}
            >
              {busy ? m.restoreBusy : m.restore}
            </Button>
          ) : null}
        </Alert>
      ) : null}
      {phone && isAdmin ? (
        <Text size="sm" mb="md">
          {m.phoneReadonly}
        </Text>
      ) : null}

      {phone ? (
        <div>
          <h2>{m.sections.info}</h2>
          {info}
          <h2>{m.tabs.members(memberCount)}</h2>
          {membersPanel}
          <h2>{m.tabs.processes(processCount)}</h2>
          {processesPanel}
        </div>
      ) : (
        <Tabs defaultValue="info" keepMounted>
          <Tabs.List aria-label={m.tabs.label}>
            <Tabs.Tab value="info">{m.tabs.info}</Tabs.Tab>
            <Tabs.Tab value="members">{m.tabs.members(memberCount)}</Tabs.Tab>
            <Tabs.Tab value="processes">{m.tabs.processes(processCount)}</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="info" pt="md">
            {info}
          </Tabs.Panel>
          <Tabs.Panel value="members" pt="md">
            {membersPanel}
          </Tabs.Panel>
          <Tabs.Panel value="processes" pt="md">
            {processesPanel}
          </Tabs.Panel>
        </Tabs>
      )}

      <ConfirmDialog
        opened={archiving}
        title={m.archiveTitle(p.name)}
        runLabel={m.archiveRun}
        busyLabel={m.archiveBusy}
        busy={busy}
        danger
        onRun={() => void act('archive')}
        onCancel={() => setArchiving(false)}
      >
        <Text>{m.archiveBody(p.name)}</Text>
      </ConfirmDialog>

      {conflict ? (
        <ConflictDialog
          conflict={conflict.error.conflict}
          what={m.conflictWhat}
          operation={conflict.operation}
          onReload={() => {
            setConflict(null);
            void project.refetch();
          }}
          onClose={() => setConflict(null)}
        />
      ) : null}
    </section>
  );
}

/** SCR-11 プロジェクト詳細・編集（DES-007・DES-008）。`/projects/new` は管理者のみ。 */
export function ProjectDetailPage() {
  const { id } = useParams();
  const { data: session } = useSession();
  if (id === undefined) {
    return can(session?.user.role, 20) ? <ProjectCreate /> : <ErrorDisplay kind="forbidden" />;
  }
  // URL の ID が UUID でなければ API を呼ばずに 404（SEC-073）
  if (!isUuid(id)) return <ErrorDisplay kind="notFound" />;
  return <ProjectView id={id} key={id} />;
}
