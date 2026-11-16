/** 最新の取得状況と自動反映の文言（詳細設計 画面 5.3・5.2）。 */
export const syncMessages = {
  latest: (time: string) => `最新 ${time}`,
  latestShort: (time: string) => time,
  latestLabel: (time: string) => `最新の取得時刻 ${time}`,
  waiting: '取得待ち',
  fetching: '更新中…',
  resuming: '更新しています…',
  failedBand: (last: string | null) =>
    `最新の状態を取得できていません${last ? `（最後に取得できたのは ${last}）` : ''}。通信を確認しています。`,
  retryNow: '今すぐ再取得',
  recovered: '最新の状態に戻りました',
  reflected: (n: number) => `他の利用者の変更を${n}件反映しました`,
  outOfFilter: '条件に合わなくなりました',
  deletedRow: '削除されました',
  newBuild: '画面の新しい版があります。再読み込みすると最新になります。',
  reloadPage: '再読み込み',
  taskUpdatedBy: (name: string, at: string, canSave = true) =>
    `このタスクは ${name} さんが ${at} に更新しました。${canSave ? '保存すると競合します。' : ''}`,
  taskUpdatedByUnknown: (at: string, canSave = true) =>
    `このタスクは他の人が ${at} に更新しました。${canSave ? '保存すると競合します。' : ''}`,
  loadLatest: '最新を読み込む',
  taskDeleted: 'このタスクは削除されました。',
  taskDeletedHint: '保存はできません。［閉じる］で画面を閉じてください。',
} as const;
