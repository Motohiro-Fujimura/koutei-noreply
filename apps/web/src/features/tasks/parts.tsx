import { Badge, Button, Menu, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { stateColor } from '../../lib/stateColor';
import { messages } from '../../messages';
import { settingsQuery } from '../settings/api';
import type { SettingStatus } from '../../shared';
import { describeVariance, dueInfo, type DueInfo } from './rules';
import type { StatusRef } from './types';

const m = messages.tasks;

/** タスク・カードの `project.isArchived`（API 2.2。アーカイブ中は編集・移動できない。RV3-018） */
export const isArchivedProject = (project: { isArchived: boolean }): boolean => project.isArchived;

/** 状態の一覧（設定順）と、状態ごとの色。色は並び順と個数で決まる（設計 5.5） */
export function useStatuses() {
  const query = useQuery(settingsQuery);
  const statuses = useMemo(
    () => [...(query.data?.statuses ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    [query.data],
  );
  // 状態の一覧が変わらない限り同じ参照にする（ガントの tasks が描画ごとに作り直されないように。BUG-001 関連）
  const colorOf = useCallback(
    (id: string) => {
      const i = statuses.findIndex((s) => s.id === id);
      return stateColor(i < 0 ? 1 : i + 1, statuses.length || 5);
    },
    [statuses],
  );
  return { query, statuses, colorOf };
}

/** 状態バッジ：色の四角＋状態名（完了扱いは「✓」）。色だけに頼らない */
export function StatusBadge({ status, color }: { status: StatusRef; color: { tag: string } }) {
  return (
    <span className="status-badge">
      {status.isDone ? <span aria-hidden="true">✓</span> : null}
      <span className="color-swatch" style={{ background: color.tag }} aria-hidden="true" />
      <bdi>{status.name}</bdi>
    </span>
  );
}

/** 期限バッジ（設計 5.6）。あるときだけ出す */
export function DueBadge({ due }: { due: DueInfo | null }) {
  if (!due) return null;
  const text = due.kind === 'overdue' ? m.due.overdue(due.days) : m.due.soon(due.days);
  return (
    <Badge
      className={due.kind === 'overdue' ? 'due-badge due-overdue' : 'due-badge due-soon'}
      variant="outline"
      color={due.kind === 'overdue' ? 'red' : 'yellow'}
      size="sm"
    >
      <span aria-hidden="true">{due.kind === 'overdue' ? '⚠ ' : '⏰ '}</span>
      {text}
    </Badge>
  );
}

export function dueOf(
  plannedEnd: string | null,
  today: string,
  soonDays: number,
  isDone: boolean,
): DueInfo | null {
  return dueInfo(plannedEnd, today, soonDays, isDone);
}

/** 予実差異（符号・記号・色。設計 5.6） */
export function Variance({ value }: { value: string | null }) {
  const d = describeVariance(value);
  const spoken =
    d.tone === 'over'
      ? m.variance.over(value ?? '')
      : d.tone === 'short'
        ? m.variance.short(value ?? '')
        : d.tone === 'zero'
          ? m.variance.zero
          : m.variance.none;
  return (
    <span className={`variance variance-${d.tone}`} aria-label={spoken} role="img">
      {d.text}
    </span>
  );
}

export function UserName({
  user,
  inactiveIds,
}: {
  user: { id: string; displayName: string } | null;
  inactiveIds?: ReadonlySet<string>;
}) {
  if (!user) return <>—</>;
  return (
    <bdi>
      {user.displayName}
      {inactiveIds?.has(user.id) ? m.assignee.inactive : ''}
    </bdi>
  );
}

/**
 * 状態変更メニュー（設計 5.11）。どの状態へも1回の操作で移す。現在の状態に「現在」と ✓。
 * 完了扱いの状態には、進捗率が100になる旨を添える。
 */
export function StatusMenu({
  taskName,
  current,
  statuses,
  disabled,
  disabledReason,
  onPick,
}: {
  taskName: string;
  current: StatusRef;
  statuses: readonly SettingStatus[];
  disabled?: boolean;
  disabledReason?: string | undefined;
  onPick: (status: SettingStatus) => void;
}) {
  const colorOf = (id: string) => {
    const i = statuses.findIndex((s) => s.id === id);
    return stateColor(i < 0 ? 1 : i + 1, statuses.length || 5);
  };
  return (
    <Menu position="bottom-start" withinPortal disabled={disabled}>
      <Menu.Target>
        <Button
          variant="subtle"
          size="compact-sm"
          color="dark"
          aria-label={m.list.changeStatus(taskName, current.name)}
          disabled={disabled}
          title={disabled ? disabledReason : undefined}
        >
          <StatusBadge status={current} color={colorOf(current.id)} />{' '}
          <span aria-hidden="true">▼</span>
        </Button>
      </Menu.Target>
      <Menu.Dropdown aria-label={m.menu.title}>
        {statuses.map((s) => (
          <Menu.Item key={s.id} onClick={() => onPick(s)}>
            <StatusChoice status={s} current={s.id === current.id} color={colorOf(s.id)} />
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/** 状態の選択肢1つ（メニュー・シート・「状態を選んで移す」で共通） */
export function StatusChoice({
  status,
  current,
  color,
}: {
  status: SettingStatus;
  current: boolean;
  color: { tag: string };
}) {
  return (
    <Text component="span" size="sm">
      {current ? '✓ ' : ''}
      <StatusBadge status={status} color={color} />
      {current ? `（${m.status.current}）` : ''}
      {status.isDone ? <small> {m.status.doneNote}</small> : null}
    </Text>
  );
}
