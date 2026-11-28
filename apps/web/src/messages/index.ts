import { authMessages } from './auth';
import { commonMessages } from './common';
import { csvImportMessages } from './csvImport';
import { dashboardMessages } from './dashboard';
import { ganttMessages } from './gantt';
import { historyMessages, projectHistoryMessages } from './history';
import { noticeMessages } from './notices';
import { PURPOSE_TITLE } from './purpose';
import { projectMessages } from './projects';
import { settingsMessages } from './settings';
import { syncMessages } from './sync';
import { taskMessages } from './tasks';
import { userMessages } from './users';

/** 画面の文言（詳細設計 画面 6.3・7.17 を元にする）。文言はここに集める。 */
export const messages = {
  appName: '工程管理',
  auth: authMessages,
  users: userMessages,
  common: commonMessages,
  csvImport: csvImportMessages,
  projects: projectMessages,
  settings: settingsMessages,
  notices: noticeMessages,
  tasks: taskMessages,
  gantt: ganttMessages,
  dashboard: dashboardMessages,
  sync: syncMessages,
  history: historyMessages,
  projectHistory: projectHistoryMessages,
  skipToMain: '本文へ移動',
  loading: '読み込み中です',
  nav: {
    label: 'メイン',
    dashboard: 'ダッシュボード',
    tasks: 'タスク一覧',
    kanban: 'かんばん',
    gantt: 'ガント',
    projects: 'プロジェクト',
    admin: '管理',
    csvImport: 'CSV 取り込み',
    users: 'ユーザー管理',
    settings: 'システム設定',
    notices: 'お知らせ管理',
    // スマートフォンの下部タブ
    tabDashboard: 'ダッシュ',
    tabTasks: '一覧',
    tabKanban: 'かんばん',
    tabGantt: 'ガント',
    tabMore: 'その他',
  },
  footer: {
    label: 'このシステムについて',
    purpose: PURPOSE_TITLE,
    licenses: '第三者のライセンス表記',
    newTabNote: '（新しいタブで開きます）',
  },
  user: {
    menu: '利用者メニュー',
    changePassword: 'パスワードを変更',
    logout: 'ログアウト',
  },
  context: {
    label: '絞り込み',
    mine: '自分のタスク',
  },
  error: {
    forbidden: {
      title: 'この画面を開く権限がありません',
      body: 'この画面は管理者だけが使えます。必要な場合は管理者に依頼してください。',
    },
    notFound: {
      title: '見つかりません',
      body: 'お探しの画面またはデータは見つかりませんでした。削除されたか、参照できる権限がない可能性があります。',
    },
    server: {
      title: '問題が発生しました',
      body: '処理を完了できませんでした。時間をおいて、もう一度お試しください。解決しない場合は、管理者に次の要求 ID を伝えてください。',
    },
    maintenance: {
      title: 'ただいま保守中です',
      body: 'システムの保守を行っています。しばらくしてから、もう一度開いてください。',
      /** 停止予定のお知らせがあるときだけ、終了時刻を示す（設計 7.17） */
      bodyWithEnd: (end: string) =>
        `システムの保守を行っています。終了予定は ${end} です。しばらくしてから、もう一度開いてください。`,
    },
    network: {
      title: '通信できませんでした',
      body: 'インターネットの接続を確認して、もう一度お試しください。入力した内容はそのまま残っています。',
    },
    pcOnly: {
      title: 'この画面は PC で操作してください',
      body: 'CSV 取り込み・ユーザー管理・システム設定・お知らせ管理は PC のブラウザで使えます。スマートフォンでは、ダッシュボード・一覧・かんばん・ガントの確認と、タスクの登録・編集ができます。',
    },
    unsupported: {
      title: 'お使いのブラウザに対応していません',
      body: 'お使いのブラウザでは正しく表示できない可能性があります。PC は Chrome または Edge、スマートフォンは iOS の Safari か Android の Chrome の最新版をお使いください。',
    },
    requestId: '要求 ID',
    copy: 'コピー',
    copied: 'コピーしました',
    toDashboard: 'ダッシュボードへ',
    back: '前の画面へ',
    reload: '再読み込み',
    reconnect: '今すぐ再接続',
    reconnectAuto: '60秒ごとに自動で再接続します。',
    // API が title/detail を返せない場合の代替（problem+json でない応答）
    sessionExpired: 'ログインの有効期限が切れました。もう一度ログインしてください。',
    rateLimited: '短い時間に操作が多すぎます。1分ほど待ってから、もう一度お試しください。',
  },
  session: {
    refreshFailed:
      '最新の状態を確認できていません。入力した内容はそのまま残っています。通信を確認してください。',
    retry: '再確認',
  },
  placeholder: {
    note: 'この画面は未実装です（インクリメント0の雛形）。',
  },
} as const;
