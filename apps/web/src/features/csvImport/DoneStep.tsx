import { Button, Group, Text } from '@mantine/core';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router';
import { messages } from '../../messages';
import type { CommitResult, ImportSummary } from './types';

const m = messages.csvImport.done;

/**
 * ④ 完了（設計 7.13.5）。見出しに焦点を移して読み上げる（role="status"）。
 * ［登録したプロジェクトのタスクを見る］は SCR-06（新しく作ったプロジェクトを選択した状態）。
 * 作ったプロジェクトの ID は確定の応答（#62・#60 の result）の createdProjects から取る（実装メモ W5-17）。
 */
export function DoneStep({
  summary,
  result,
  onAnother,
}: {
  summary: ImportSummary;
  /** 確定の応答。開き直した画面（取り込み済みの表示）では持っていない */
  result: CommitResult | null;
  onAnother: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  // 開き直した画面（取り込み済みの表示）では、サーバーが返す結果（summary.result）を使う
  const outcome = result ?? summary.result ?? null;
  const created = outcome?.created.tasks ?? summary.totalRows;
  // 作ったプロジェクトは応答の createdProjects の ID で選ぶ（名前での照合はしない）
  const projects = outcome?.createdProjects ?? [];
  const names =
    projects.length > 0 ? projects.map((p) => p.name) : summary.newProjects.map((p) => p.name);
  const to =
    projects.length > 0 ? `/tasks?project=${projects.map((p) => p.id).join(',')}` : '/tasks';
  return (
    <section aria-labelledby="csv-done-heading">
      <h2 id="csv-done-heading" ref={heading} tabIndex={-1} className="step-heading">
        <span role="status">
          <span aria-hidden="true">✓ </span>
          {outcome || summary.totalRows > 0 ? m.heading(created) : m.headingNoCount}
        </span>
      </h2>
      {names.length > 0 ? <Text>{m.newProjects(names.join('、'))}</Text> : null}
      {outcome && outcome.addedMembers > 0 ? (
        <Text>{m.addedMembers(outcome.addedMembers)}</Text>
      ) : null}
      <Group mt="md" gap="sm">
        <Button component={Link} to={to}>
          {m.viewTasks}
        </Button>
        <Button variant="default" onClick={onAnother}>
          {m.another}
        </Button>
      </Group>
      <Text mt="md" size="sm">
        {m.verify}
      </Text>
    </section>
  );
}
