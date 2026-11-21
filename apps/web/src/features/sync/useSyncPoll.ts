import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { setIdleExpiresAtFromSync } from '../../api/activity';
import { apiFetch } from '../../api/client';
import { isApiError } from '../../api/problem';
import { POLL_INTERVAL_MS } from '../../shared';
import { applyShared, planSync, type SyncPlan } from './applySync';
import { nextDelayMs, registerPollNow, updateSyncStatus } from './syncStore';
import { normalizeChanges, type SyncResponse } from './types';

/** 画面（一覧・かんばん・ガント・ダッシュボード）が受け取る、表示中のビューに関わる変更 */
export interface ViewChanges {
  /** 変わったタスクの ID と、削除されたタスクの ID */
  taskIds: string[];
  deletedTaskIds: string[];
  /** 変更が多すぎる・巻き戻りなどで、ID では追えない（全部取り直す） */
  wholesale: boolean;
}

export interface UseSyncPollOptions {
  /** 表示中のビューの応答の `cursor`。取れるまで（undefined）は呼ばない */
  cursor: number | undefined;
  /** 表示中のプロジェクトだけに絞る（空なら絞らない） */
  projectIds?: readonly string[] | undefined;
  /** true の間（ドラッグ中）は他の人の変更の反映を保留し、false に戻ったら反映する（設計 7.7.5・5.3） */
  hold?: boolean | undefined;
  /** 止める（スマートフォンで詳細を全画面で出している間など） */
  enabled?: boolean | undefined;
  /**
   * ビューの取り直し。取り直しが終わったら解決する。ビューごとに、強調・印・読み上げをここで行う。
   * 呼ばれるのは、ビューに関わる変更があったときだけ。
   */
  reflect: (changes: ViewChanges, plan: SyncPlan) => Promise<void>;
  /** 間隔の基準（試験用。既定は20秒） */
  intervalMs?: number;
}

/**
 * 画面に埋め込まれたビルド ID（vite.config.ts の define。環境変数 VITE_BUILD_ID、未設定・計測用ビルドは 'dev'）。
 * 'dev' のときは比べる相手がないので、最初に受け取った buildId を基準にする（開発・試験用。RV7-010）。
 */
export function embeddedBuildId(): string {
  return typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : 'dev';
}

/** Retry-After（秒）をミリ秒に。ない・不正なら 0。長すぎる値は5分で打ち切る（取得が止まったままにしない） */
export function retryAfterToMs(seconds: number | undefined): number {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(seconds, 300) * 1000;
}

function mergeChanges(a: ViewChanges | null, b: ViewChanges): ViewChanges {
  if (!a) return b;
  return {
    taskIds: [...new Set([...a.taskIds, ...b.taskIds])],
    deletedTaskIds: [...new Set([...a.deletedTaskIds, ...b.deletedTaskIds])],
    wholesale: a.wholesale || b.wholesale,
  };
}

/**
 * 変更確認（GET /sync。API 4.8・ADR-005）のポーリング。
 * - 20秒ごと。失敗が1回あれば60秒に延ばし（429 で Retry-After があれば、その秒数〔最大5分〕が長いほうに）、2回連続で帯（`syncStore`）。裏のタブでは止め、表に戻ったら即時に1回。
 * - 操作に数えられない（`apiFetch` が `/sync` を数えない）。ログイン期限の時刻は `sessionIdleExpiresAt` で更新する。
 * - 設定・お知らせ・名簿・メンバー・開いているタスクは共通で取り直し、ビューは `reflect` に任せる。
 */
export function useSyncPoll(options: UseSyncPollOptions): void {
  const client = useQueryClient();
  const { cursor, enabled = true } = options;
  const ready = enabled && cursor !== undefined;

  // 最新の値を、ループの中から読む（再購読せずに更新するため）
  const opt = useRef(options);
  useEffect(() => {
    opt.current = options;
  });
  const cursorRef = useRef<number | null>(null);
  const pending = useRef<ViewChanges | null>(null);
  const pendingPlan = useRef<SyncPlan | null>(null);
  const lastToday = useRef<string | null>(null);
  const firstBuild = useRef<string | null>(null);
  const flush = useRef<() => void>(() => undefined);

  // ビューの応答の cursor は、最初の1回だけ使う（始点）。以後の since は変更確認の応答の cursor だけで進める。
  // ビューの取り直しで分かるのは、そのビューの行だけで、設定・名簿・メンバー・開いているタスクの変更は
  // 分からないため、ビューの cursor で飛ばすと取りこぼす（DES-061・RV4-002）。自分の書き込みの強調は ownWrites で除く。
  useEffect(() => {
    if (cursor !== undefined && cursorRef.current === null) cursorRef.current = cursor;
  }, [cursor]);

  useEffect(() => {
    if (!ready) return undefined;
    let stopped = false;
    let timer: number | null = null;
    let failures = 0;
    // 429（回数制限）のとき、サーバーが示した待ち時間（Retry-After。秒）。次の取得までの間隔の下限にする
    let retryAfterMs = 0;
    let inflight: AbortController | null = null;
    let running = false;
    const base = opt.current.intervalMs ?? POLL_INTERVAL_MS;

    // ビューの取得が済んだ時点を「最新」の起点にする（最初の取得まで20秒の空白を作らない）
    updateSyncStatus({ active: true, lastOkAt: Date.now(), failures: 0, recovered: false });

    const schedule = (ms: number) => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void poll(false), ms);
    };

    const reflectNow = async (changes: ViewChanges, plan: SyncPlan) => {
      try {
        await opt.current.reflect(changes, plan);
      } catch {
        /* 取り直しの失敗は、次の取得で回復する */
      }
    };

    flush.current = () => {
      const changes = pending.current;
      const plan = pendingPlan.current;
      if (!changes || !plan) return;
      pending.current = null;
      pendingPlan.current = null;
      void reflectNow(changes, plan);
    };

    const poll = async (resuming: boolean) => {
      if (stopped || running) return;
      if (document.hidden) return; // 表に戻ったら即時に取る（visibilitychange）
      if (cursorRef.current === null) return;
      running = true;
      inflight = new AbortController();
      updateSyncStatus({ phase: 'fetching', resuming });
      try {
        const projectIds = opt.current.projectIds ?? [];
        const resp = await apiFetch<SyncResponse>('/sync', {
          query: {
            since: cursorRef.current,
            projectId: projectIds.length ? projectIds : undefined,
          },
          signal: inflight.signal,
        });
        const changes = normalizeChanges(resp.changes);
        const normalized: SyncResponse = { ...resp, changes };
        const wasFailing = failures >= 2;
        failures = 0;
        retryAfterMs = 0;
        updateSyncStatus({
          phase: 'idle',
          resuming: false,
          lastOkAt: Date.now(),
          failures: 0,
          recovered: wasFailing,
        });
        if (resp.sessionIdleExpiresAt) setIdleExpiresAtFromSync(resp.sessionIdleExpiresAt);
        if (resp.buildId) {
          if (firstBuild.current === null) {
            // 基準：埋め込みの ID。'dev' のときは最初に受け取った ID
            const embedded = embeddedBuildId();
            firstBuild.current = embedded === 'dev' ? resp.buildId : embedded;
          }
          if (firstBuild.current !== resp.buildId) updateSyncStatus({ newBuild: true });
        }
        const plan = planSync(normalized, lastToday.current);
        lastToday.current = resp.today;
        cursorRef.current = resp.cursor;
        applyShared(client, plan);
        if (plan.views) {
          const vc: ViewChanges = {
            taskIds: plan.taskIds,
            deletedTaskIds: plan.deletedTaskIds,
            wholesale: plan.everything || changes.tasks.overflow || plan.todayChanged,
          };
          if (opt.current.hold) {
            pending.current = mergeChanges(pending.current, vc);
            pendingPlan.current = plan;
          } else {
            await reflectNow(vc, plan);
          }
        }
      } catch (e) {
        if (stopped || (e instanceof DOMException && e.name === 'AbortError')) {
          running = false;
          // 裏のタブへ移って中断しただけなら、表に戻ったときの取得に任せる
          if (!stopped && !document.hidden) schedule(base);
          return;
        }
        // 401 はログイン画面へ移る処理（apiFetch）に任せる。失敗として数えない
        if (!(isApiError(e) && e.status === 401)) {
          failures += 1;
          retryAfterMs =
            isApiError(e) && e.status === 429 ? retryAfterToMs(e.retryAfterSeconds) : 0;
          updateSyncStatus({ phase: 'idle', resuming: false, failures, recovered: false });
        } else {
          updateSyncStatus({ phase: 'idle', resuming: false });
        }
      } finally {
        running = false;
      }
      if (!stopped) schedule(Math.max(nextDelayMs(failures, base), retryAfterMs));
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        inflight?.abort();
      } else {
        void poll(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    registerPollNow(() => void poll(false));
    schedule(base);

    return () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      inflight?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      registerPollNow(null);
      flush.current = () => undefined;
      // 最後に取得できた時刻は残す（一覧からかんばんへ移っても、表示が空白にならない）
      updateSyncStatus({ active: false, phase: 'idle', resuming: false, failures: 0 });
    };
  }, [ready, client]);

  // ドラッグが終わったら、保留した変更を反映する
  const hold = options.hold ?? false;
  useEffect(() => {
    if (!hold) flush.current();
  }, [hold]);
}
