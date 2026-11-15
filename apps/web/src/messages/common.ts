/** 共通の部品の文言（入力の破棄 6.2、競合 5.4、取得の失敗 6.1、お知らせの帯 5.2）。 */
export const commonMessages = {
  discard: {
    title: '入力内容を破棄しますか？',
    body: '入力中の内容は保存されていません。破棄しますか？',
    run: '破棄する',
    busy: '破棄しています…',
    back: '編集に戻る',
  },
  conflict: {
    title: '他の人が先に更新しています',
    by: (name: string, at: string, what: string) =>
      `${name} さんが ${at} に${what}を更新しました。`,
    byUnknown: (what: string) => `他の人が${what}を更新しました。`,
    notApplied: 'あなたの操作は反映されていません。',
    operation: (text: string) => `操作：${text}`,
    deleted: (what: string) => `${what}は削除されたため、操作できません。`,
    reload: '最新を読み込む',
    keep: '閉じる',
    keepHint: '「閉じる」を選ぶと、入力した内容を残したまま画面に戻ります。',
  },
  archived: {
    body: 'このプロジェクトはアーカイブされたため、変更できません。管理者にプロジェクトの復元を依頼してください。',
  },
  loadFailed: (what: string) =>
    `${what}を読み込めませんでした。通信状況を確認して、もう一度お試しください。`,
  reload: '再読み込み',
  loadingLong: '読み込み中…',
  saving: '保存しています…',
  requiredMark: '（必須）',
  charsLeft: (left: number) => `あと ${left} 文字`,
  othersChanged: (latest: string) =>
    `他の人も変更しました（最新：${latest}）。このまま保存すると、他の人の値を上書きします。`,
  invalidChars: '表示されない文字（制御文字）が含まれています。その文字を取り除いてください。',
  charsOver: (over: number) => `${over} 文字超えています`,
  cancel: 'キャンセル',
  close: '閉じる',
  busy: '混み合っています。数秒待ってから、もう一度操作してください。',
  notice: {
    region: 'お知らせ',
    label: 'お知らせ',
    more: (n: number) => `ほか ${n} 件`,
    hideMore: '閉じる',
    expand: '全文を表示',
    collapse: '1行に戻す',
    stop: (range: string) => `${range} に停止します。`,
  },
} as const;
