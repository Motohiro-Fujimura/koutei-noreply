import { useSyncExternalStore } from 'react';

/**
 * 最新の取得状況（設計 5.3）。ポーリングを動かしている画面（一覧・かんばん・ガント・ダッシュボード）が更新し、
 * コンテキストバーの「●最新 hh:mm:ss」と、失敗が続いたときの帯が読む。
 */
export interface SyncStatusState {
  /** ポーリングを動かしている画面があるか（なければ何も出さない） */
  active: boolean;
  phase: 'idle' | 'fetching';
  /** 最後に取得できた時刻（ミリ秒） */
  lastOkAt: number | null;
  /** 連続の失敗の回数 */
  failures: number;
  /** 表に戻ったあとの即時の取得中 */
  resuming: boolean;
  /** 失敗が続いたあと、復帰した直後（短く読み上げる） */
  recovered: boolean;
  /** 画面のビルドとサーバーのビルドが違う */
  newBuild: boolean;
}

const INITIAL: SyncStatusState = {
  active: false,
  phase: 'idle',
  lastOkAt: null,
  failures: 0,
  resuming: false,
  recovered: false,
  newBuild: false,
};

let state: SyncStatusState = INITIAL;
let pollNow: (() => void) | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((l) => l());
}

export function updateSyncStatus(patch: Partial<SyncStatusState>): void {
  state = { ...state, ...patch };
  emit();
}

export function resetSyncStatus(): void {
  state = INITIAL;
  pollNow = null;
  emit();
}

export function getSyncStatus(): SyncStatusState {
  return state;
}

export function subscribeSyncStatus(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSyncStatus(): SyncStatusState {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus, getSyncStatus);
}

/** ［今すぐ再取得］の呼び先（動いているポーリングが登録する） */
export function registerPollNow(fn: (() => void) | null): void {
  pollNow = fn;
}
export function requestPollNow(): void {
  pollNow?.();
}

/** 次の取得までの間隔（ミリ秒）。20秒、失敗のあとは60秒（設計 5.3・ADR-005） */
export function nextDelayMs(failures: number, base = 20_000): number {
  return failures <= 0 ? base : 60_000;
}
