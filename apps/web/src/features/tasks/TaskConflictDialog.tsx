import { Alert, Button, Group, Radio, Table, Text } from '@mantine/core';
import { AppModal } from '../../components/AppModal';
import { useState } from 'react';
import { useAlertDialogRole } from '../../hooks/useAlertDialogRole';
import { formatDateTime } from '../../lib/datetime';
import { messages } from '../../messages';
import { adoptedValues, compareRows, type TaskKey, type TaskValues } from './taskValues';
import { formatDate } from './rules';

const t = messages.tasks.detail;
const c = t.cmp;

/** 項目の値の表示用の変換（選択肢は名前、工数は h、進捗率は %） */
export interface ValueNames {
  status: (id: string) => string;
  process: (id: string) => string;
  user: (id: string) => string;
}

export function showValue(key: TaskKey, v: string, names: ValueNames): string {
  if (v === '') return c.empty;
  switch (key) {
    case 'statusId':
      return names.status(v);
    case 'processId':
      return names.process(v);
    case 'plannedAssigneeId':
    case 'actualAssigneeId':
      return names.user(v);
    case 'plannedHours':
    case 'actualHours':
      return `${v}h`;
    case 'progress':
      return `${v}%`;
    case 'plannedStartDate':
    case 'plannedEndDate':
      return formatDate(v);
    case 'actualStartAt':
    case 'actualEndAt':
      return v.replace(/-/g, '/').replace('T', ' ');
    default:
      return v;
  }
}

/**
 * タスクの版の競合（409 VERSION_CONFLICT）のダイアログ（設計 7.9.6・DES-125）。
 * 最新の内容とあなたの入力で値が違う項目だけを比べ、項目ごとに採用を選ばせる。
 * - ［この内容で読み込む］：選んだ採用の内容を入力にし、版番号を最新にする。保存はしない。
 * - ［最新の内容だけ読み込む］：入力を破棄して最新にする。
 * - ［閉じる］：変えた項目だけ入力を残し、変えていない項目は最新にする。基準・版番号も最新（RV2-001）。
 */
export function TaskConflictDialog({
  who,
  at,
  mine,
  baseline,
  latest,
  names,
  onLoadAdopted,
  onLoadLatest,
  onKeep,
}: {
  who: string | null;
  at: string | null;
  mine: TaskValues;
  baseline: TaskValues;
  latest: TaskValues;
  names: ValueNames;
  onLoadAdopted: (values: TaskValues) => void;
  onLoadLatest: () => void;
  onKeep: () => void;
}) {
  const roleRef = useAlertDialogRole();
  const rows = compareRows(mine, baseline, latest);
  const [choice, setChoice] = useState<Partial<Record<TaskKey, 'latest' | 'mine'>>>({});
  const line = who && at ? c.by(who, formatDateTime(at)) : c.byUnknown;
  const latestHead = c.latest(who ?? messages.tasks.conflict.otherPerson);

  return (
    <AppModal
      opened
      onClose={onKeep}
      title={c.title}
      size="xl"
      closeOnClickOutside={false}
      withCloseButton={false}
      centered
    >
      <div ref={roleRef}>
        <Alert color="yellow" mb="sm" title={`⚠ ${line}`}>
          <Text size="sm">{c.notApplied}</Text>
        </Alert>
        {rows.length === 0 ? (
          <Text size="sm">{c.noDiff}</Text>
        ) : (
          <Table aria-label={c.table} withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th scope="col">{c.item}</Table.Th>
                <Table.Th scope="col">{latestHead}</Table.Th>
                <Table.Th scope="col">{c.mine}</Table.Th>
                <Table.Th scope="col">{c.adopt}</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((r) => {
                const label = t.label[r.key as keyof typeof t.label] ?? r.key;
                const value = choice[r.key] ?? r.initial;
                return (
                  <Table.Tr key={r.key}>
                    <Table.Th scope="row">{label}</Table.Th>
                    <Table.Td>
                      <bdi>{showValue(r.key, r.latest, names)}</bdi>
                    </Table.Td>
                    <Table.Td>
                      {r.mineChanged ? <bdi>{showValue(r.key, r.mine, names)}</bdi> : c.unchanged}
                      {r.both ? (
                        <Text size="xs" fw={700}>
                          {c.both}
                        </Text>
                      ) : null}
                    </Table.Td>
                    <Table.Td>
                      <Radio.Group
                        value={value}
                        onChange={(v) =>
                          setChoice((p) => ({ ...p, [r.key]: v === 'mine' ? 'mine' : 'latest' }))
                        }
                        aria-label={c.adoptFor(label)}
                      >
                        <Group gap="sm">
                          <Radio value="latest" label={c.adoptLatest} />
                          {r.mineChanged ? <Radio value="mine" label={c.adoptMine} /> : null}
                        </Group>
                      </Radio.Group>
                    </Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        )}
        <Group justify="flex-end" mt="lg" gap="sm" wrap="wrap">
          <Button
            data-autofocus
            onClick={() => onLoadAdopted(adoptedValues(mine, latest, choice, rows))}
          >
            {c.loadAdopted}
          </Button>
          <Button variant="default" onClick={onLoadLatest}>
            {c.loadLatestOnly}
          </Button>
          <Button variant="default" onClick={onKeep}>
            {c.keep}
          </Button>
        </Group>
      </div>
    </AppModal>
  );
}
