import { Tabs } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { LoadErrorCard, LoadingRows } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { settingsQuery, pickItems } from '../features/settings/api';
import { DueSoonTab } from '../features/settings/DueSoonTab';
import { ListTab } from '../features/settings/ListTab';
import { useUnsavedGuard } from '../hooks/useDiscardGuard';
import { messages } from '../messages';

const m = messages.settings;

type TabKey = 'statuses' | 'categories' | 'dueSoon';

/**
 * SCR-15 システム設定（DES-010）。管理者のみ・PC のみ（入口は AdminGate）。
 * タブごとに保存する。未保存の入力があるタブには文字（「未保存」）の目印を付け、画面を離れるときは破棄の確認を出す。
 * すべてのタブを描画したままにして、タブを切り替えても入力を失わない。
 */
export function SettingsPage() {
  const query = useQuery(settingsQuery);
  const [dirty, setDirty] = useState<Record<TabKey, boolean>>({
    statuses: false,
    categories: false,
    dueSoon: false,
  });
  const guard = useUnsavedGuard(Object.values(dirty).some(Boolean));

  const setStatusesDirty = useCallback(
    (v: boolean) => setDirty((d) => ({ ...d, statuses: v })),
    [],
  );
  const setCategoriesDirty = useCallback(
    (v: boolean) => setDirty((d) => ({ ...d, categories: v })),
    [],
  );
  const setDueSoonDirty = useCallback((v: boolean) => setDirty((d) => ({ ...d, dueSoon: v })), []);

  const data = query.data;
  const statuses = useMemo(() => (data ? pickItems('status', data) : []), [data]);
  const categories = useMemo(() => (data ? pickItems('category', data) : []), [data]);

  const tab = (key: TabKey, label: string) => (
    <Tabs.Tab value={key}>
      {label}
      {dirty[key] ? (
        <>
          <span aria-hidden="true"> ●</span>
          <span className="visually-hidden">（{m.common.unsaved}）</span>
        </>
      ) : null}
    </Tabs.Tab>
  );

  return (
    <section data-scr="SCR-15">
      <PageHeading title={m.title} />
      {query.isPending ? (
        <LoadingRows label={messages.projects.list.loading} />
      ) : query.isError && !data ? (
        <LoadErrorCard
          message={m.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : data ? (
        <Tabs defaultValue="statuses" keepMounted>
          <Tabs.List aria-label={m.tabs.label}>
            {tab('statuses', m.tabs.statuses)}
            {tab('categories', m.tabs.categories)}
            {tab('dueSoon', m.tabs.dueSoon)}
          </Tabs.List>
          <Tabs.Panel value="statuses" pt="md">
            <ListTab
              kind="status"
              items={statuses}
              cursor={data.cursor}
              onDirtyChange={setStatusesDirty}
            />
          </Tabs.Panel>
          <Tabs.Panel value="categories" pt="md">
            <ListTab
              kind="category"
              items={categories}
              cursor={data.cursor}
              onDirtyChange={setCategoriesDirty}
            />
          </Tabs.Panel>
          <Tabs.Panel value="dueSoon" pt="md">
            <DueSoonTab
              value={data.dueSoonDays.value}
              version={data.dueSoonDays.version}
              today={data.today}
              onDirtyChange={setDueSoonDirty}
            />
          </Tabs.Panel>
        </Tabs>
      ) : null}
      {guard.dialog}
    </section>
  );
}
