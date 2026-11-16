/** SCR-05 ダッシュボードの文言（詳細設計 画面 7.5 を元にする）。 */
export const dashboardMessages = {
  title: 'ダッシュボード',
  loading: 'ダッシュボードを読み込み中です',
  loadFailed: (what: string) => `${what}を読み込めませんでした。`,
  target: (projects: number, mine: boolean) =>
    `対象：全${projects}プロジェクト${mine ? '・自分のタスク' : ''}`,
  emptyNoProject:
    '参加しているプロジェクトがありません。管理者にプロジェクトへの追加を依頼してください。',
  emptyNoTask: 'タスクがまだありません。',
  create: '＋ 新規タスク',
  overdue: { title: '期限切れ', count: (n: number) => `${n} 件`, link: '一覧で見る' },
  soon: {
    title: (days: number) => `期限間近（${days}日以内）`,
    count: (n: number) => `${n} 件`,
    link: '一覧で見る',
  },
  statusCounts: { title: '状態別の件数（全体）', none: '状態がありません。' },
  dueList: {
    title: (n: number) => `期限切れ・期限間近のタスク（${n}件）`,
    empty: '期限切れ・期限間近のタスクはありません。',
    loadFailed: '期限切れ・期限間近のタスク',
    cols: {
      due: '期限',
      name: 'タスク名',
      project: 'プロジェクト',
      end: '予定終了日',
      assignee: '予定担当者',
      status: '状態',
    },
    open: (name: string) => `『${name}』を開く`,
  },
  projects: {
    title: 'プロジェクトごとの進み具合',
    sort: '並び替え',
    sortName: '名前順',
    sortProgress: '進捗率の低い順',
    category: (name: string) => `区分：${name}`,
    noCategory: '区分：—',
    progress: '進捗',
    noTasks: '—（タスクがありません）',
    taskCount: (n: number) => `タスク ${n}件`,
    overdue: (n: number) => `期限切れ ${n}`,
    open: (name: string) => `プロジェクト『${name}』を開く`,
    statusLabel: '状態別の件数',
  },
  security: {
    title: 'セキュリティのお知らせ',
    showAll: 'すべて表示',
    showLess: '最新5件だけ表示',
    footer: '身に覚えのない操作があれば、すぐに他の管理者と運用担当者に連絡してください。',
    by: (actor: string) => `、操作：${actor}`,
    event: (kind: string, name: string, when: string, by: string): string => {
      const tail = `（${when}${by}）`;
      switch (kind) {
        case 'admin_created':
          return `管理者${name} さんが作成されました${tail}`;
        case 'admin_promoted':
          return `${name} さんが管理者になりました${tail}`;
        case 'mfa_enrolled':
          return `管理者${name} さんの多要素認証が登録されました${tail}`;
        case 'mfa_reset':
          return `${name} さんの多要素認証がリセットされました${tail}`;
        case 'admin_password_reset':
          return `管理者${name} さんのパスワードが再設定されました${tail}`;
        case 'admin_deactivated':
          return `管理者${name} さんが無効化されました${tail}`;
        case 'admin_reactivated':
          return `管理者${name} さんが再び有効になりました${tail}`;
        default:
          return `${name} さんに関するセキュリティ上の操作がありました${tail}`;
      }
    },
  },
} as const;
