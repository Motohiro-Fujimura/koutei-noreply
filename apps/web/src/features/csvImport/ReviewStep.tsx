import { Alert, Button, Group, Select, Table, Text, type ComboboxData } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { isApiError, type ApiError } from '../../api/problem';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ConflictDialog } from '../../components/ConflictDialog';
import { FormAlert } from '../../components/FormAlert';
import { LoadErrorCard } from '../../components/LoadErrorCard';
import { useUnsavedGuard } from '../../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../../lib/apiMessage';
import { messages } from '../../messages';
import type { FieldError } from '../../shared';
import { isReauthCancelled, useReauth } from '../auth/ReauthDialog';
import { directoryQuery } from '../tasks/api';
import { commitImport, discardImport, fetchImport, importKey, saveMapping } from './api';
import { suggestCandidates } from './candidates';
import type { CommitResult, ImportSummary, UnmatchedAssignee } from './types';

const m = messages.csvImport.review;

/** 「未設定（メモに残す）」の選択肢の値（利用者の ID と重ならない） */
export const NONE_VALUE = '__none__';

const START_PATH = '/admin/csv-import';

/** サーバーの確定の最大時間（API の csv-commit：全体 90 秒。RV5-006） */
const SERVER_COMMIT_MAX_MS = 90_000;

/**
 * 通信が切れた後の確定の結果の確認（RV5-006。間隔と打ち切りはここ 1 か所）。
 * 確認を始めてから `giveUpMs` を過ぎても未確定（validated）のときだけ「確定されませんでした」とする。
 * サーバーの確定の最大時間（90 秒）より長くし、処理中のものを未確定と誤って知らせない。
 * 試験で短くするため変更できる形にしてある。
 */
export const VERIFY = { intervalMs: 5000, giveUpMs: SERVER_COMMIT_MAX_MS + 30_000 };

/** 保存済みの対応付けを、画面の選択の値にする。未保存（キーなし）は undefined */
function savedChoice(a: UnmatchedAssignee): string | undefined {
  return a.mapping === undefined ? undefined : (a.mapping.userId ?? NONE_VALUE);
}

type Choice = Record<string, string | undefined>;

function initialChoice(summary: ImportSummary): Choice {
  return Object.fromEntries(summary.unmatchedAssignees.map((a) => [a.sourceName, savedChoice(a)]));
}

/** 名前が多いときは折りたたむ（設計 7.13.4：［名前を全部表示］） */
function NameList({ names }: { names: string[] }) {
  const LIMIT = 5;
  const [all, setAll] = useState(false);
  const shown = all ? names : names.slice(0, LIMIT);
  return (
    <>
      {shown.map((n, i) => (
        <span key={`${n}-${i}`}>
          {i > 0 ? '／' : ''}
          <bdi>{n}</bdi>
        </span>
      ))}
      {names.length > LIMIT ? (
        <>
          {all ? '' : '…'}{' '}
          <Button
            size="compact-xs"
            variant="subtle"
            aria-expanded={all}
            onClick={() => setAll((v) => !v)}
          >
            {all ? m.showLess : m.showAll}
          </Button>
        </>
      ) : null}
    </>
  );
}

/** 知らない見出しの数が多いとき、名前を出すのはここまで（SEC-100。残りは「ほか N 件」） */
export const UNKNOWN_COLUMNS_SHOWN = 20;

/**
 * 読み飛ばす列（知らない見出し）。名前は取り込んだファイルの任意の文字列のため、1件ずつ `<bdi>` で囲み
 * （双方向の制御文字で周りの表示を入れ替えられない）、多いときは「ほか N 件」にする（SEC-100）。
 */
function UnknownColumns({ names, count }: { names: string[]; count: number }) {
  const shown = names.slice(0, UNKNOWN_COLUMNS_SHOWN);
  // サーバーは名前を最大 50 件に切るため、総数（unknownColumnCount）との差も「ほか」に含める
  const rest = Math.max(count, names.length) - shown.length;
  return (
    <>
      {m.unknownColumnsLead}
      {shown.map((n, i) => (
        <span key={`${n}-${i}`}>
          {i > 0 ? '、' : ''}
          <bdi>{n}</bdi>
        </span>
      ))}
      {rest > 0 ? m.unknownColumnsMore(rest) : null}
      {m.unknownColumnsTail}
    </>
  );
}

function warningText(code: string, fallback: string, count: number | undefined): string {
  switch (code) {
    case 'DUPLICATE_FILE':
      return m.warnings.DUPLICATE_FILE;
    case 'LEADING_APOSTROPHE_REMOVED':
      return m.warnings.LEADING_APOSTROPHE_REMOVED(count);
    case 'FORMULA_LIKE_VALUES':
      return m.warnings.FORMULA_LIKE_VALUES(count);
    default:
      return fallback;
  }
}

/**
 * ③ 確認と担当者の対応付け（エラーがないとき。設計 7.13.4・REQ-050）。
 * - 対応付けは、すべての名前を選んだ時点でサーバーへ保存する（#61。メンバーに追加される人の一覧を確定の前に見せるため）。
 * - 確定は確認ダイアログ → 再認証（#62。直近5分以内に確認コードがなければ）。通信が切れたときは結果を確認する。
 */
export function ReviewStep({
  summary,
  onCommitted,
}: {
  summary: ImportSummary;
  onCommitted: (done: { result: CommitResult; summary: ImportSummary }) => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const reauth = useReauth();
  const id = summary.id;
  const unmatched = summary.unmatchedAssignees;
  const empty = summary.totalRows === 0;

  const directory = useQuery(directoryQuery);
  const users = useMemo(
    () => (directory.data?.items ?? []).filter((u) => u.isActive),
    [directory.data],
  );

  const [choice, setChoice] = useState<Choice>(() => initialChoice(summary));
  const [saving, setSaving] = useState(false);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  /** 保存に成功した選択（取り直しの反映が遅れる間に、同じ選択を二重に保存しない） */
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<ErrorText | null>(null);
  const [memoErrors, setMemoErrors] = useState<FieldError[]>([]);
  const [showUnselected, setShowUnselected] = useState(false);
  const [confirm, setConfirm] = useState<'dup' | 'main' | null>(null);
  const [committing, setCommitting] = useState(false);
  const [commitError, setCommitError] = useState<{ error: ErrorText; stale: boolean } | null>(null);
  const [verifying, setVerifying] = useState(false);
  // 結果を確認できないまま打ち切った状態（RV5-020）。確定のボタンは出さない
  const [unverified, setUnverified] = useState(false);
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<ErrorText | null>(null);

  const unselected = unmatched.filter((a) => choice[a.sourceName] === undefined);
  const allChosen = unselected.length === 0;
  const choiceKey = JSON.stringify(unmatched.map((a) => choice[a.sourceName] ?? null));
  const differs =
    unmatched.some((a) => choice[a.sourceName] !== savedChoice(a)) && savedKey !== choiceKey;

  // 保存していない選択があるまま画面を離れるとき（設計 6.2・6.3）
  const guard = useUnsavedGuard(differs);

  const currentVersion = () =>
    queryClient.getQueryData<ImportSummary>(importKey(id))?.version ?? summary.version;
  const refetchSummary = () => void queryClient.invalidateQueries({ queryKey: importKey(id) });

  /** 対応付けを保存する。保存できたら true */
  const save = async (): Promise<boolean> => {
    setSaving(true);
    setSaveError(null);
    try {
      const next = await saveMapping(
        id,
        currentVersion(),
        unmatched.map((a) => {
          const v = choice[a.sourceName];
          return {
            sourceName: a.sourceName,
            userId: v === NONE_VALUE || v === undefined ? null : v,
          };
        }),
      );
      queryClient.setQueryData(importKey(id), next);
      setMemoErrors([]);
      setFailedKey(null);
      setSavedKey(choiceKey);
      return true;
    } catch (e) {
      setFailedKey(choiceKey);
      if (isApiError(e) && e.code === 'IMPORT_MEMO_OVERFLOW') {
        setMemoErrors(e.errors);
      } else if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
        setSaveError({ message: m.versionConflict });
        refetchSummary();
      } else if (
        isApiError(e) &&
        (e.code === 'IMPORT_EXPIRED' || e.code === 'IMPORT_ALREADY_COMMITTED')
      ) {
        refetchSummary(); // 画面の入口が、期限切れ・確定済みの表示に切り替える
      } else {
        setSaveError(describeApiError(e));
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  // すべての名前を選んだら、保存していない選択を自動で保存する（失敗した同じ選択は繰り返さない）
  useEffect(() => {
    if (empty || !allChosen || !differs || saving || committing || failedKey === choiceKey) return;
    // 保存はこの副作用から始める（選択の変更への反応）。状態の更新は save の中で行う
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 外部（サーバー）との同期
    void save();
    // save は毎回作り直される。選択・保存状態の変化だけを契機にする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [empty, allChosen, differs, saving, committing, failedKey, choiceKey]);

  // 通信が切れて結果が分からないときは、確定の結果を取り直す（再度の確定は出さない。設計 7.13.4）
  useEffect(() => {
    if (!verifying) return undefined;
    let stopped = false;
    const startedAt = Date.now();
    const check = async () => {
      try {
        const latest = await fetchImport(id);
        if (stopped) return;
        queryClient.setQueryData(importKey(id), latest);
        // サーバーの確定の最大時間を過ぎても未確定のままなら、確定されなかったと判断する（処理中の可能性があるうちは決めない）
        if (latest.status === 'validated' && Date.now() - startedAt >= VERIFY.giveUpMs) {
          setVerifying(false);
          setCommitError({ error: { message: m.notCommitted }, stale: false });
        }
        // committed なら、画面の入口がキャッシュの更新を受けて完了の表示に切り替える
      } catch (e) {
        if (stopped) return;
        if (isApiError(e) && (e.code === 'IMPORT_EXPIRED' || e.status === 404)) {
          setVerifying(false);
          refetchSummary();
        }
        // それ以外（通信の失敗）は次の確認まで待つ。ただし giveUpMs を過ぎたら打ち切る（RV5-020。設計 7.13.4）
        if (Date.now() - startedAt >= VERIFY.giveUpMs) {
          setVerifying(false);
          setUnverified(true);
          setCommitError({ error: { message: m.verifyFailed }, stale: false });
        }
      }
    };
    void check();
    const timer = setInterval(() => void check(), VERIFY.intervalMs);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // 確認の開始・終了だけを契機にする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [verifying]);

  const focusFirstUnselected = (index: number) =>
    window.setTimeout(() => document.getElementById(`csv-map-${index}`)?.focus(), 0);

  const onCommitClick = async () => {
    setCommitError(null);
    if (!allChosen) {
      setShowUnselected(true);
      const first = unmatched.findIndex((a) => choice[a.sourceName] === undefined);
      focusFirstUnselected(first);
      return;
    }
    if (differs && !(await save())) return;
    const dup = summary.warnings.some((w) => w.code === 'DUPLICATE_FILE');
    setConfirm(dup ? 'dup' : 'main');
  };

  const onCommitError = (e: unknown) => {
    setUnverified(false);
    setConfirm(null);
    if (!isApiError(e)) {
      setCommitError({ error: describeApiError(e), stale: false });
      return;
    }
    if (e.isNetworkError || e.status === 502 || e.status === 504) {
      setVerifying(true);
    } else if (e.code === 'IMPORT_IN_PROGRESS') {
      setCommitError({ error: { message: m.inProgress }, stale: false });
    } else if (e.code === 'IMPORT_STALE') {
      setCommitError({ error: { message: m.stale }, stale: true });
    } else if (e.code === 'VERSION_CONFLICT') {
      setConflict(e);
    } else if (e.code === 'IMPORT_EXPIRED' || e.code === 'IMPORT_ALREADY_COMMITTED') {
      refetchSummary();
    } else if (e.code === 'IMPORT_MAPPING_INCOMPLETE') {
      setCommitError({ error: { message: m.mappingIncomplete }, stale: false });
      refetchSummary();
    } else if (e.code === 'IMPORT_MEMO_OVERFLOW') {
      setMemoErrors(e.errors);
    } else {
      setCommitError({ error: describeApiError(e), stale: false });
    }
  };

  const runCommit = async () => {
    setCommitting(true);
    setCommitError(null);
    try {
      const result = await reauth.run(() => commitImport(id, currentVersion()));
      setConfirm(null);
      // 作ったプロジェクト・工程・区分・メンバー・タスクを、ほかの画面の表示に反映する
      for (const key of [['tasks'], ['projects'], ['project'], ['settings'], ['users']]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
      onCommitted({ result, summary });
    } catch (e) {
      // 再認証をやめたときは、確認ダイアログに戻る（何も実行されていない）
      if (!isReauthCancelled(e)) onCommitError(e);
    } finally {
      setCommitting(false);
    }
  };

  const reselect = () => {
    guard.bypass();
    void navigate(START_PATH);
  };

  const runCancel = async () => {
    setCancelBusy(true);
    setCancelError(null);
    try {
      await discardImport(id);
      guard.bypass();
      void navigate(START_PATH);
    } catch (e) {
      if (isApiError(e) && (e.code === 'IMPORT_EXPIRED' || e.status === 404)) {
        guard.bypass();
        void navigate(START_PATH);
        return;
      }
      setCancelError(describeApiError(e));
    } finally {
      setCancelBusy(false);
    }
  };

  // ---- 選択肢（候補を先頭に） ----
  const optionsFor = (source: string): ComboboxData => {
    const candidates = suggestCandidates(
      source,
      users.map((u) => ({ id: u.id, displayName: u.displayName })),
    );
    const candidateIds = new Set(candidates.map((c) => c.id));
    const others = users.filter((u) => !candidateIds.has(u.id));
    return [
      { value: NONE_VALUE, label: m.noneOption },
      ...(candidates.length
        ? [
            {
              group: m.groupCandidates,
              items: candidates.map((u) => ({ value: u.id, label: u.displayName })),
            },
          ]
        : []),
      { group: m.groupUsers, items: others.map((u) => ({ value: u.id, label: u.displayName })) },
    ];
  };

  const busy = saving || committing || verifying;

  if (empty) {
    return (
      <section aria-labelledby="csv-review-heading">
        <h2 id="csv-review-heading" className="step-heading">
          {m.heading}
        </h2>
        <FormAlert tone="error">{m.empty}</FormAlert>
        <Button variant="default" onClick={() => void runCancel()}>
          {messages.csvImport.errors.reselect}
        </Button>
        {guard.dialog}
      </section>
    );
  }

  const newProjectNames = summary.newProjects.map((p) => p.name);
  const existingNames = summary.existingProjects.map((p) => m.taskCountOf(p.name, p.taskCount));

  return (
    <section aria-labelledby="csv-review-heading">
      <h2 id="csv-review-heading" className="step-heading">
        {m.heading}
      </h2>
      <FormAlert tone="info">
        <span aria-hidden="true">✓ </span>
        {m.ok}
      </FormAlert>
      <FormAlert tone="error" error={saveError} />
      {commitError ? (
        <>
          <FormAlert tone="error" error={commitError.error} />
          {commitError.stale ? (
            <Button mb="md" variant="default" onClick={reselect}>
              {m.reselectFile}
            </Button>
          ) : null}
        </>
      ) : null}
      {verifying ? (
        <Alert color="blue" role="status" mb="md" title={m.verifying}>
          <Text size="sm">{m.verifyLead}</Text>
          <Button mt="xs" size="compact-sm" variant="default" onClick={refetchSummary}>
            {m.verifyNow}
          </Button>
        </Alert>
      ) : null}

      {summary.warnings.length > 0 ? (
        <Alert color="yellow" mb="md" title={m.warningsHeading}>
          <ul className="plain-list">
            {summary.warnings.map((w) => (
              <li key={w.code}>{warningText(w.code, w.message, w.count)}</li>
            ))}
          </ul>
        </Alert>
      ) : null}

      <h3 className="csv-subheading">{m.contentHeading}</h3>
      <ul className="csv-summary">
        <li>
          {m.tasks(summary.totalRows)}
          {summary.excludedExampleRows > 0 ? m.excluded(summary.excludedExampleRows) : null}
        </li>
        {summary.unknownColumns.length > 0 ? (
          <li>
            <UnknownColumns names={summary.unknownColumns} count={summary.unknownColumnCount} />
          </li>
        ) : null}
        {summary.newProjects.length > 0 ||
        summary.newCategories.length > 0 ||
        summary.newProcesses.length > 0 ? (
          <li>
            {m.newProjects(summary.newProjects.length)}
            {newProjectNames.length > 0 ? (
              <>
                {'（'}
                <NameList names={newProjectNames} />
                {'）'}
              </>
            ) : null}
            {'　'}
            {m.newCategories(summary.newCategories.length)}
            {summary.newCategories.length > 0 ? (
              <>
                {'（'}
                <NameList names={summary.newCategories} />
                {'）'}
              </>
            ) : null}
            {'　'}
            {m.newProcesses(summary.newProcesses.length)}
          </li>
        ) : null}
        {summary.existingProjects.length > 0 ? (
          <li>
            {m.existingProjects(summary.existingProjects.length)}
            {'（'}
            <NameList names={existingNames} />
            {'）'}
          </li>
        ) : null}
      </ul>

      <h3 className="csv-subheading">{m.mappingHeading}</h3>
      {directory.isError ? (
        <LoadErrorCard
          message={m.directoryFailed}
          error={directory.error}
          onRetry={() => void directory.refetch()}
        />
      ) : null}
      {unmatched.length === 0 ? (
        <Text>{m.mappingNone}</Text>
      ) : (
        <>
          {showUnselected && unselected.length > 0 ? (
            <FormAlert tone="error" error={{ message: m.unselectedAlert(unselected.length) }} />
          ) : null}
          <div className="csv-map-wrap">
            <Table aria-label={m.mappingTable} withTableBorder>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th scope="col">{m.mappingCols.source}</Table.Th>
                  <Table.Th scope="col">{m.mappingCols.used}</Table.Th>
                  <Table.Th scope="col" className="num">
                    {m.mappingCols.rows}
                  </Table.Th>
                  <Table.Th scope="col">{m.mappingCols.target}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {unmatched.map((a, i) => (
                  <Table.Tr key={a.sourceName}>
                    <Table.Td>
                      <bdi>{a.sourceName}</bdi>
                    </Table.Td>
                    <Table.Td>{m.used(a.plannedRowCount, a.actualRowCount)}</Table.Td>
                    <Table.Td className="num">
                      {m.rowsOf(a.plannedRowCount, a.actualRowCount)}
                    </Table.Td>
                    <Table.Td>
                      <Select
                        id={`csv-map-${i}`}
                        aria-label={m.selectLabel(a.sourceName)}
                        placeholder={m.selectPlaceholder}
                        searchable
                        nothingFoundMessage={m.nothingFound}
                        disabled={busy || directory.isPending}
                        data={optionsFor(a.sourceName)}
                        value={choice[a.sourceName] ?? null}
                        error={
                          showUnselected && choice[a.sourceName] === undefined
                            ? m.unselectedCell
                            : undefined
                        }
                        onChange={(v) => {
                          setChoice((prev) => ({ ...prev, [a.sourceName]: v ?? undefined }));
                          setCommitError(null);
                        }}
                      />
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </div>
          <Group mt="sm" gap="md" align="center">
            <Button
              variant="default"
              size="compact-sm"
              disabled={busy}
              onClick={() =>
                setChoice(Object.fromEntries(unmatched.map((a) => [a.sourceName, NONE_VALUE])))
              }
            >
              {m.allNone}
            </Button>
            <Text size="sm" role="status" aria-live="polite">
              {unselected.length > 0 ? m.unselected(unselected.length) : ''}
              {saving ? m.saving : ''}
            </Text>
          </Group>
          <Text size="sm" mt="xs">
            {m.noneNote}
          </Text>
          {memoErrors.length > 0 ? (
            <Alert color="red" role="alert" mt="sm" title={m.memoOverflow}>
              <ul className="plain-list">
                {memoErrors.map((e, i) => (
                  <li key={i}>{m.memoOverflowRow(e.row ?? null, e.no ?? null)}</li>
                ))}
              </ul>
            </Alert>
          ) : null}
        </>
      )}

      {summary.membersToAdd.length > 0 ? (
        <>
          <h3 className="csv-subheading">{m.membersHeading}</h3>
          <Text size="sm">{m.membersLead}</Text>
          <ul className="plain-list">
            {summary.membersToAdd.map((x) => (
              <li key={`${x.userId}-${x.projectName}`}>
                <bdi>{m.member(x.displayName, x.projectName)}</bdi>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <Text mt="lg" fw={700}>
        {m.commitNote(summary.totalRows)}
      </Text>
      <Group mt="sm" gap="sm">
        {unverified ? null : (
          <Button
            onClick={() => void onCommitClick()}
            disabled={busy || memoErrors.length > 0}
            loading={committing}
            loaderProps={{ size: 'xs' }}
          >
            {committing ? m.committing : m.commit}
          </Button>
        )}
        <Button
          variant="default"
          disabled={committing || verifying}
          onClick={() => setCancelOpen(true)}
        >
          {m.cancel}
        </Button>
      </Group>

      <ConfirmDialog
        opened={confirm === 'dup'}
        title={m.dupTitle}
        runLabel={m.dupRun}
        busyLabel={m.dupRun}
        cancelLabel={m.confirmBack}
        danger
        onRun={() => setConfirm('main')}
        onCancel={() => setConfirm(null)}
      >
        <Text>{m.dupBody}</Text>
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirm === 'main'}
        title={m.confirmTitle}
        runLabel={m.confirmRun}
        busyLabel={m.confirmBusy}
        cancelLabel={m.confirmBack}
        busy={committing}
        onRun={() => void runCommit()}
        onCancel={() => setConfirm(null)}
      >
        <Text>{m.confirmBody(summary.totalRows)}</Text>
        {summary.membersToAdd.length > 0 ? (
          <Text mt="xs">{m.confirmMembers(summary.membersToAdd.length)}</Text>
        ) : null}
      </ConfirmDialog>
      <ConfirmDialog
        opened={cancelOpen}
        title={m.cancelTitle}
        runLabel={m.cancelRun}
        busyLabel={m.cancelBusy}
        cancelLabel={m.cancelBack}
        busy={cancelBusy}
        danger
        error={<FormAlert tone="error" error={cancelError} />}
        onRun={() => void runCancel()}
        onCancel={() => {
          setCancelOpen(false);
          setCancelError(null);
        }}
      >
        <Text>{m.cancelBody}</Text>
      </ConfirmDialog>
      {conflict ? (
        <ConflictDialog
          conflict={conflict.conflict}
          what={m.conflictWhat}
          operation={m.conflictOperation}
          onReload={() => {
            setConflict(null);
            refetchSummary();
          }}
          onClose={() => setConflict(null)}
        />
      ) : null}
      {reauth.dialog}
      {guard.dialog}
    </section>
  );
}
