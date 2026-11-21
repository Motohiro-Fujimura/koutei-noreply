/** CSV 取り込み（SCR-13。詳細設計 画面 7.13）と CSV 出力（SCR-06。7.6.6）の文言。 */
export const csvImportMessages = {
  title: 'CSV 取り込み',
  stepsLabel: '取り込みの段階',
  current: '現在',
  steps: ['ファイルを選ぶ', '検査結果', '確認・担当者の対応付け', '完了'],
  /** ① */
  upload: {
    heading: 'ファイルを選ぶ',
    dropZone: 'ここに CSV ファイルをドロップ、または［ファイルを選ぶ］を押してください。',
    dropZoneLabel: 'CSV ファイルの置き場所',
    pick: 'ファイルを選ぶ',
    selected: (name: string, size: string) => `選択中：${name}（${size}）`,
    none: '選択中のファイルはありません。',
    notes: [
      'Excel で「CSV（コンマ区切り）」または「CSV UTF-8（コンマ区切り）」として保存したファイルを選びます。',
      '5MB以下、5,000行以下。新規登録のみです（既にあるタスクは更新されません）。',
      '日付のセルは年を含む形式（例：2026/9/30）にしてください。年のない日付は取り込めません。',
    ],
    guide: '手順は「CSV 形式の説明書」を見てください。',
    inspect: '検査する',
    inspecting: '検査しています…（5,000行で最大1分ほどかかります）',
    cancelInspect: 'やめる',
    inspectCancelled: '検査をやめました。ファイルは取り込まれていません。',
    // 画面での検査（7.13.2）
    noFile: 'ファイルが選択されていません。取り込む CSV ファイルを選んでください。',
    notCsv: (name: string) =>
      `CSV 形式のファイルではありません（選んだファイル：${name}）。Excel で『CSV（コンマ区切り）』として保存し直してから選んでください。`,
    tooLarge: (size: string) =>
      `ファイルが5MBを超えています（現在 ${size}）。ファイルを分けて取り込んでください。`,
    failed: '検査できませんでした。通信状況を確認して、もう一度［検査する］を押してください。',
    fileErrors: 'ファイル全体の誤り',
  },
  /** ② */
  errors: {
    heading: '検査結果',
    summary: (n: number, shown?: number) =>
      `エラーが ${n.toLocaleString('ja-JP')} 件あります${shown === undefined ? '' : `（先頭 ${shown.toLocaleString('ja-JP')} 件を表示）`}。1件も登録されていません。エラーを直したファイルで、もう一度検査してください。`,
    /** 切り詰めて返された（総数が表示件数より多い）とき。総数は見出しの件数、これは一部表示の注記 */
    truncatedHint:
      '一部だけを表示しています。直したファイルでもう一度検査すると、残りのエラーが表示されます。',
    countOfTotal: (total: number) => `（全体で ${total.toLocaleString('ja-JP')} 件）`,
    fileLevel: 'ファイル全体の誤りもあります。',
    filterLabel: '項目',
    filterAll: 'すべて',
    sortLabel: '並び',
    sortRow: '行番号の昇順',
    sortField: '項目名の順',
    count: (shown: number, total: number) => `${total}件中 ${shown}件を表示`,
    tableLabel: '検査で見つかったエラーの一覧',
    cols: {
      row: '行',
      no: 'No.',
      field: '項目',
      value: '入力されていた値',
      reason: '理由と直し方',
    },
    noValue: '―',
    reselect: 'ファイルを選び直す',
  },
  /** ③ */
  review: {
    heading: '確認と担当者の対応付け',
    ok: '検査が完了しました。エラーはありません。',
    empty:
      '取り込むタスクがありません（記入例の行だけ、または空のファイルです）。ファイルを確認してください。',
    contentHeading: '取り込む内容',
    tasks: (n: number) => `取り込むタスク：${n} 件`,
    excluded: (n: number) => `（記入例の行を ${n} 行除外しました）`,
    unknownColumnsLead: '読み飛ばす列：',
    unknownColumnsMore: (n: number) => `、ほか ${n.toLocaleString('ja-JP')} 件`,
    unknownColumnsTail: '（知らない見出しの列は取り込みません）',
    newProjects: (n: number) => `新しく作るプロジェクト：${n} 件`,
    newCategories: (n: number) => `区分に追加：${n} 件`,
    newProcesses: (n: number) => `新しく作る工程：${n} 件`,
    existingProjects: (n: number) => `既存のプロジェクトに追加：${n} 件`,
    taskCountOf: (name: string, n: number) => `${name}（${n} 件）`,
    showAll: '名前を全部表示',
    showLess: '名前を折りたたむ',
    mappingHeading: '担当者の対応付け（登録ユーザーと一致しない名前だけ）',
    mappingNone: '登録ユーザーと一致しない担当者名はありません。',
    mappingTable: '担当者の対応付けの表',
    mappingCols: {
      source: '取り込みファイルの名前',
      used: '使われている欄',
      rows: '行数',
      target: '対応する登録ユーザー（必須）',
    },
    used: (planned: number, actual: number) =>
      planned > 0 && actual > 0 ? '予定・実' : planned > 0 ? '予定' : '実',
    rowsOf: (planned: number, actual: number) => String(Math.max(planned, actual, 0)),
    selectLabel: (source: string) => `${source} に対応する登録ユーザー`,
    selectPlaceholder: '選択してください',
    searchPlaceholder: '選択してください（名前で絞り込めます）',
    nothingFound: '一致する登録ユーザーがいません',
    groupCandidates: '候補（名前が近い登録ユーザー）',
    groupUsers: '登録ユーザー',
    noneOption: '未設定（メモに残す）',
    allNone: 'すべて「未設定」にする',
    unselected: (n: number) => `対応付け未選択 ${n} 件`,
    unselectedCell: 'この名前の対応付けが未選択です',
    verifyFailed: '結果を確認できませんでした。通信状況を確認して、画面を再読み込みしてください。',
    notCommitted:
      '取り込みはまだ完了していません。内容を確認して、もう一度［取り込みを確定］を押してください。',
    unselectedAlert: (n: number) =>
      `対応付けが未選択の名前が${n}件あります。登録ユーザーを選ぶか『未設定』を選んでください。`,
    noneNote:
      '「未設定」にした行は、担当者欄を空にして登録し、元の名前をメモに「移行元の予定担当者：担当者Z」の形で残します。',
    directoryFailed: '登録ユーザーの一覧を読み込めませんでした。',
    saving: '対応付けを保存しています…',
    saved: '対応付けを保存しました。',
    memoOverflow:
      'メモが2,000文字を超えるため、移行元の名前を追記できません。登録ユーザーを選ぶか、CSV のメモを短くして取り込み直してください。',
    memoOverflowRow: (row: number | null, no: string | number | null) =>
      row === null ? '該当の行' : `${row} 行目${no === null || no === '' ? '' : `（No.${no}）`}`,
    membersHeading: 'メンバーに追加される人',
    membersLead:
      '取り込みを確定すると、次の人がプロジェクトのメンバーに追加され、そのプロジェクトを見られるようになります。',
    member: (name: string, project: string) => `${name} → ${project}`,
    commitNote: (n: number) =>
      `登録：${n} 件のタスクを登録します。登録後に取り消すことはできません。`,
    commit: '取り込みを確定',
    cancel: '中止',
    committing: '取り込んでいます…（最大1分）',
    verifying: '取り込みの結果を確認しています…',
    verifyNow: '今すぐ確認する',
    verifyLead:
      '通信が途中で切れたため、取り込みが済んだかを確認しています。結果が分かるまで、もう一度の確定はできません。',
    warnings: {
      DUPLICATE_FILE:
        '以前に取り込んだファイルと同じ内容です。もう一度取り込むとタスクが重複します。',
      LEADING_APOSTROPHE_REMOVED: (n: number | undefined) =>
        `先頭の『'』を外した値が ${n ?? 0} 件あります（本システムが出力した CSV の印のため）。`,
      FORMULA_LIKE_VALUES: (n: number | undefined) =>
        `『=』『+』『-』『@』で始まる値が ${n ?? 0} 件あります。値はそのまま登録し、CSV に出力するときは先頭に『'』を付けます。`,
    },
    warningsHeading: '確認してください',
    // 確認ダイアログ（5.7）
    confirmTitle: '取り込みを確定しますか？',
    confirmBody: (n: number) => `${n}件のタスクを登録します。登録後に取り消すことはできません。`,
    confirmMembers: (n: number) =>
      `プロジェクトのメンバーに追加される人が ${n} 人います（上の一覧のとおり）。`,
    confirmRun: '登録する',
    confirmBusy: '取り込んでいます…',
    confirmBack: 'やめる',
    dupTitle: '以前に取り込んだファイルと同じ内容です',
    dupBody: 'もう一度取り込むとタスクが重複します。このまま進みますか？',
    dupRun: 'このまま進む',
    // 中止の確認
    cancelTitle: 'この取り込みを中止しますか？',
    cancelBody:
      '検査済みの内容は破棄されます。もう一度取り込むには、ファイルを選び直してください。',
    cancelRun: '中止する',
    cancelBusy: '中止しています…',
    cancelBack: '戻る',
    // 失敗
    inProgress: 'ほかの取り込みを処理中です。しばらく待ってから、もう一度確定してください。',
    stale:
      '検査のあとに設定が変わったため取り込めませんでした。もう一度ファイルを選んで検査してください。',
    conflictWhat: 'この取り込み',
    conflictOperation: '取り込みを確定する',
    mappingIncomplete:
      '対応付けが済んでいない名前があります。登録ユーザーを選ぶか『未設定』を選んでください。',
    reselectFile: 'ファイルを選び直す',
    versionConflict: '取り込みの内容が他の画面で更新されたため、最新の内容を読み込みました。',
    loadFailed: '取り込みの状態を読み込めませんでした。',
    cancelFailed: '取り込みを中止できませんでした。',
  },
  /** URL の取り込みが使えないとき */
  expired: {
    title: 'この取り込みは使えません',
    body: 'この取り込みの有効期限（24時間）が切れました。もう一度ファイルを選んでください。',
    notFound: 'この取り込みは見つかりません。もう一度ファイルを選んでください。',
    restart: 'ファイルを選ぶ',
  },
  /** ④ */
  done: {
    heading: (n: number) => `${n} 件のタスクを登録しました。`,
    headingNoCount: '取り込みは完了しています。',
    newProjects: (names: string) => `新しく作ったプロジェクト：${names}`,
    addedMembers: (n: number) => `プロジェクトのメンバーに追加した人：${n} 人`,
    viewTasks: '登録したプロジェクトのタスクを見る',
    another: '別のファイルを取り込む',
    verify: '移行の確認：一覧から CSV を出力し、元のファイルの B〜M列と見比べてください。',
  },
  /** SCR-06 の CSV 出力（7.6.6） */
  export: {
    button: (n: number) => `CSV 出力（${n} 件）`,
    buttonLabel: (n: number) =>
      `CSV 出力（${n} 件）。画面の絞り込み・並べ替えと同じ条件で出力します`,
    /** 件数がまだ分からない（読み込み中・読み込み失敗）とき */
    buttonUnknown: 'CSV 出力',
    buttonLabelUnknown: 'CSV 出力。画面の絞り込み・並べ替えと同じ条件で出力します',
    empty: '出力するタスクがありません',
    making: 'CSV を作成しています…',
    done: (name: string) => `${name} を保存しました。`,
    /** 429 RATE_LIMITED。同時の出力（SEC-098 ①）と1分あたりの回数（SEC-098 ③）の両方（サーバーが見分ける印を返すまでは1つの文にする） */
    rateLimited:
      'ほかの CSV 出力を作成中か、短い時間に何度も出力したため、受け付けられませんでした。1分ほど待ってから、もう一度［CSV 出力］を押してください。',
    failed: 'CSV を作成できませんでした。時間をおいて、もう一度［CSV 出力］を押してください。',
    note: "記号（= + - @ など）で始まる値には、Excel で式として扱われないよう先頭に ' が付きます。",
  },
} as const;
