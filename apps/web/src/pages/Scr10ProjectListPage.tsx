import { Badge, Box, Button, Checkbox, Group, Table, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { apiFetch } from '../api/client';
import { useSession } from '../api/session';
import { LoadErrorCard, LoadingRows } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { formatPeriod } from '../features/projects/format';
import { useIsPhone } from '../hooks/useIsPhone';
import { can } from '../lib/access';
import { messages } from '../messages';
import type { ProjectListItem } from '../shared';

const m = messages.projects.list;

export const PROJECTS_KEY = ['projects'] as const;

type SortKey = 'name' | 'category' | 'period' | 'progress';
type SortDir = 'asc' | 'desc';
interface Sort {
  key: SortKey;
  dir: SortDir;
}

const SORT_KEYS: readonly SortKey[] = ['name', 'category', 'period', 'progress'];

/** URL の `sort=name:asc`（設計 5.9）。形が違えば既定の順（名前順＝サーバーの順）。 */
function parseSort(raw: string | null): Sort | null {
  if (!raw) return null;
  const [key, dir] = raw.split(':');
  if (SORT_KEYS.includes(key as SortKey) && (dir === 'asc' || dir === 'desc')) {
    return { key: key as SortKey, dir };
  }
  return null;
}

function sortValue(p: ProjectListItem, key: SortKey): string | number | null {
  switch (key) {
    case 'name':
      return p.name;
    case 'category':
      return p.category.name;
    case 'period':
      return p.startDate ?? p.endDate;
    case 'progress':
      return p.progressPercent;
  }
}

/** 空の値は昇順・降順どちらでも常に末尾（設計 5.10） */
export function sortProjects(items: ProjectListItem[], sort: Sort | null): ProjectListItem[] {
  if (!sort) return items;
  const sign = sort.dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    const x = sortValue(a, sort.key);
    const y = sortValue(b, sort.key);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    if (typeof x === 'number' && typeof y === 'number') return sign * (x - y);
    return sign * String(x).localeCompare(String(y), 'ja');
  });
}

function progressText(p: ProjectListItem): string {
  return p.progressPercent === null ? m.none : `${p.progressPercent}%`;
}

/** SCR-10 プロジェクト一覧（DES-007）。管理者は全プロジェクト、担当者・閲覧者はメンバーのもの。 */
export function ProjectListPage() {
  const { data: session } = useSession();
  const isAdmin = can(session?.user.role, 20);
  const phone = useIsPhone();
  const [params, setParams] = useSearchParams();
  const includeArchived = params.get('archived') === '1';
  const sort = parseSort(params.get('sort'));

  const query = useQuery({
    queryKey: [...PROJECTS_KEY, { includeArchived }],
    queryFn: ({ signal }) =>
      apiFetch<{ items: ProjectListItem[] }>('/projects', {
        query: { includeArchived: includeArchived ? 'true' : undefined },
        signal,
      }),
  });

  const rows = sortProjects(query.data?.items ?? [], sort);

  const setParam = (key: string, value: string | null) => {
    const next = new URLSearchParams(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  /** 1回で昇順、もう1回で降順、3回目で既定の順（設計 5.10） */
  const cycleSort = (key: SortKey) => {
    if (sort?.key !== key) setParam('sort', `${key}:asc`);
    else if (sort.dir === 'asc') setParam('sort', `${key}:desc`);
    else setParam('sort', null);
  };

  const sortHeader = (key: SortKey, label: string) => {
    const active = sort?.key === key ? sort.dir : null;
    return (
      <Table.Th
        scope="col"
        aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'}
      >
        <Button
          variant="subtle"
          size="compact-sm"
          color="dark"
          aria-label={m.sortBy(label)}
          onClick={() => cycleSort(key)}
        >
          {label}
          <span aria-hidden="true">{active === 'asc' ? ' ▲' : active === 'desc' ? ' ▼' : ''}</span>
        </Button>
      </Table.Th>
    );
  };

  const createButton =
    isAdmin && !phone ? (
      <Button component={Link} to="/projects/new">
        {m.create}
      </Button>
    ) : null;

  return (
    <section data-scr="SCR-10">
      <Group justify="space-between" align="flex-start" mb="md">
        <PageHeading title={m.title} />
        <Group gap="md" align="center">
          <Checkbox
            label={m.includeArchived}
            checked={includeArchived}
            onChange={(e) => setParam('archived', e.currentTarget.checked ? '1' : null)}
          />
          {createButton}
        </Group>
      </Group>

      {query.isPending ? (
        <LoadingRows label={m.loading} />
      ) : query.isError && !query.data ? (
        <LoadErrorCard
          message={m.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : rows.length === 0 ? (
        <div>
          <Text>{isAdmin ? m.emptyAdmin : m.emptyOther}</Text>
          {createButton ? <Box mt="sm">{createButton}</Box> : null}
        </div>
      ) : phone ? (
        <ul className="project-cards" aria-label={m.tableLabel}>
          {rows.map((p) => (
            <li key={p.id} className={p.isArchived ? 'archived-row' : undefined}>
              <Link to={`/projects/${p.id}`}>
                <bdi>{p.name}</bdi>
              </Link>
              <div>
                <bdi>{p.category.name}</bdi> {m.col.progress}：{progressText(p)}{' '}
                {p.isArchived ? <Badge variant="outline">{m.archivedBadge}</Badge> : null}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Table.ScrollContainer minWidth={820}>
          <Table className="project-table" striped withTableBorder>
            <Table.Caption className="visually-hidden">{m.tableLabel}</Table.Caption>
            <Table.Thead>
              <Table.Tr>
                {sortHeader('name', m.col.name)}
                {sortHeader('category', m.col.category)}
                {sortHeader('period', m.col.period)}
                <Table.Th scope="col" className="num">
                  {m.col.members}
                </Table.Th>
                <Table.Th scope="col" className="num">
                  {m.col.tasks}
                </Table.Th>
                {sortHeader('progress', m.col.progress)}
                <Table.Th scope="col">{m.col.status}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((p) => (
                <Table.Tr key={p.id} className={p.isArchived ? 'archived-row' : undefined}>
                  <Table.Th scope="row" fw={400}>
                    <Link to={`/projects/${p.id}`}>
                      <bdi>{p.name}</bdi>
                    </Link>
                  </Table.Th>
                  <Table.Td>
                    <bdi>{p.category.name}</bdi>
                  </Table.Td>
                  <Table.Td>{formatPeriod(p.startDate, p.endDate) ?? m.none}</Table.Td>
                  <Table.Td className="num">{p.memberCount}</Table.Td>
                  <Table.Td className="num">{p.taskCount}</Table.Td>
                  <Table.Td className="num">{progressText(p)}</Table.Td>
                  <Table.Td>
                    {p.isArchived ? <Badge variant="outline">{m.archivedBadge}</Badge> : null}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </section>
  );
}
