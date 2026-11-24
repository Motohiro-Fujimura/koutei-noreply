# E2E 基盤（テスト工程 7a 工程D）

| 項目     | 内容                                                                               |
| -------- | ---------------------------------------------------------------------------------- |
| 作成者   | qa-engineer                                                                        |
| 作成日   | 2026-11-24                                                                         |
| 根拠     | テスト計画書 4.2・4.3・5章・10.1（工程D）・11.1 決定 #3・#4・#5                    |
| 実行手順 | `tests/e2e/README.md`（利用者の PowerShell 向け。pnpm が無い場合の代替も記載）     |

TC-201〜228・231〜246 のシナリオの本格的な実装は工程E・F。ここでは、それを載せる土台と、動作確認（スモーク）までを作った。

## 1. 構成

```
tests/
├── e2e/
│   ├── playwright.config.ts     設定。Chrome（既定）・Edge（project）。API・画面を webServer で起動
│   ├── tsconfig.json            型検査用（pnpm typecheck:e2e）
│   ├── README.md                実行手順
│   ├── fixtures/index.ts        test / expect。loginAs・submitLogin・submitMfaCode・accounts・state
│   ├── support/
│   │   ├── env.ts               接続先・ポート・鍵の決定と安全弁（assertE2eDatabase）
│   │   ├── accounts.ts          試験用アカウント・標準データの型と読み出し
│   │   ├── totp.ts              TOTP の計算（RFC 6238）と「未使用の区間」の待ち合わせ
│   │   ├── db.ts                koutei_e2e への直接の SQL（時刻の操作・巻き戻し・確認）
│   │   └── time.ts              時間の操作（ブラウザの時計・DB の時刻）
│   ├── setup/
│   │   ├── setup.ts             DB の作り直し → マイグレーション → 初期データ
│   │   └── seed.ts              標準データの投入（乱数のパスワード・TOTP の秘密）
│   ├── specs/
│   │   ├── smoke.spec.ts                       スモーク（SMOKE-1〜3）
│   │   └── tc238-gantt-keyboard.prep.spec.ts   TC-238 の下準備（5章の既知の問題を参照）
│   ├── .env.e2e      （git 管理外）E2E 専用の認証用の鍵。setup が乱数で作る
│   ├── .state/       （git 管理外）試験用アカウントと標準データの ID
│   └── .output/      （git 管理外）実行結果（HTML レポート・失敗時のトレース・画像）
└── perf/README.md              空（工程G で使う。koutei_perf は作成済み）
```

ルートの `package.json`：`@playwright/test` 1.65.1（版を完全固定。既存の `playwright-core` 1.65.1 と同じ）と、スクリプト
`e2e:setup`・`e2e`・`e2e:edge`・`typecheck:e2e`。製品コード（`apps/`・`packages/`）は変えていない。

## 2. サーバーと DB

| 項目         | 内容                                                                                                                                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API          | `node --import tsx src/server.ts`（apps/api で起動。開発用の起動と同じ）。ポート 3100、`127.0.0.1`。環境変数は設定ファイルから直接渡し、`apps/api/.env` は読ませない（`--env-file` を付けない）                      |
| 画面         | Vite の開発サーバー（`vite --host 127.0.0.1 --port 5273 --strictPort`）。`API_PROXY_TARGET=http://127.0.0.1:3100`。ブラウザは `http://127.0.0.1:5273` を開く（`__Host-sid` の Cookie は 127.0.0.1 の http でも使える） |
| 既存サーバー | `reuseExistingServer: false`。開発用（3000・5173）が動いていても使い回さない。ポートが塞がっていれば起動に失敗する                                                                                                      |
| E2E 専用 DB  | `koutei_e2e`（所有者 app_owner。UTF8・照合順序 C・UTC。scripts/db/roles.sql と同じ設定）。実行ごとに作り直す                                                                                                             |
| 負荷用 DB    | `koutei_perf`（同じ設定。作成とマイグレーションのみ。データは工程G）                                                                                                                                                    |
| 接続情報     | `apps/api/.env` の `DATABASE_URL`（app_user）・`MIGRATION_DATABASE_URL`（app_owner）の **DB 名だけを差し替えて**使う（ファイルは書き換えない）。`E2E_DATABASE_URL`・`E2E_MIGRATION_DATABASE_URL` で上書き可（CI 用）       |
| 作り直し     | スーパーユーザー（ルート `.env` の `PG_SUPERUSER_PASSWORD`、または環境変数）で psql を呼び、接続を切って DROP → CREATE。**対象は koutei_e2e・koutei_perf の許可リストだけ**。ロールのパスワードは変えない（開発 DB の接続を壊さない） |
| 鍵           | HMAC・TOTP 暗号鍵は E2E 専用に乱数で作り、`tests/e2e/.env.e2e`（git 管理外）に置く                                                                                                                                      |

**安全弁**：`assertE2eDatabase` が、接続先の DB 名が許可リストに無ければ例外にする（`support/env.ts`、`support/db.ts` のすべての接続、`seed.ts`）。
接続文字列のクエリ（`?host=` など）は捨てる。koutei_dev・koutei_test・本番・stg には、この基盤から接続しない。

## 3. 試験用アカウントと標準データ

`pnpm e2e:setup` が作る。パスワード（`E2e-` ＋乱数 24 桁の 16 進 ＋`-Zk7`）と TOTP の秘密（20 バイト）は実行ごとに乱数で、
`tests/e2e/.state/accounts.json` にだけ書く（git 管理外）。ハッシュは本番と同じ Argon2id のパラメータ。

| キー         | ログイン ID     | 役割   | 状態                                                           |
| ------------ | --------------- | ------ | -------------------------------------------------------------- |
| `admin`      | `e2e-admin`     | 管理者 | TOTP 登録済み                                                  |
| `adminFresh` | `e2e-admin-new` | 管理者 | 初期パスワード（72時間）＋登録コード（24時間）。TOTP 未登録     |
| `memberA`    | `e2e-member-a`  | 担当者 | 3プロジェクトのメンバー                                        |
| `memberB`    | `e2e-member-b`  | 担当者 | 主要プロジェクトのメンバー                                     |
| `viewer`     | `e2e-viewer`    | 閲覧者 | 主要・ガントのメンバー                                         |
| `outsider`   | `e2e-outsider`  | 担当者 | メンバーなし                                                   |
| `disabled`   | `e2e-disabled`  | 担当者 | 無効化済み                                                     |

| プロジェクト         | 工程                  | タスク                                                                                                                                                  |
| -------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E2E主要プロジェクト  | E2E要件・E2E設計      | 8 件：期限切れ（昨日）・今日・3日後（期限間近）・4日後・対応済み・確認済み・完了・日付なし。日付は実行日（JST）からの相対                              |
| E2E第二プロジェクト  | なし                  | 1 件                                                                                                                                                    |
| E2Eガント試験        | E2E工程               | 5 件：通常（-3〜+5日）・長期・期限切れ・開始日なし・日付なし（TC-238・239 用）                                                                          |

状態 5 段階・区分 3・期限間近日数 3 はマイグレーション 0005 の初期値。製品の seed（`prisma/seed/dev.ts`）は接続先の許可リスト
（`_dev`・`_test` で終わる DB 名）に合わないため使わず、`seed.ts` が app_owner の Prisma Client で直接作る。
テスト計画書 5.2 の「標準データ」のうち、変更履歴・お知らせ・CSV は未投入（必要なシナリオ側で作る。工程E）。

## 4. ログイン・TOTP・時間の操作

### 4.1 ログイン（fixture）

- `loginAs(page, 'admin')`：画面から ID・パスワード → 管理者は確認コード（SCR-02）まで入れ、通常の状態になるまで待つ。
  **2回目以降は同じアカウントのセッション Cookie を再利用**する（`{ reuse: false }` で無効。失効・ログアウトを試験した後は `forgetLogin(key)`）。
- `submitLogin(page, id, pw)`・`submitMfaCode(page, loginId, secret)`：ログイン自体を試験する TC-201・202 用の部品。
- 各試験の前に `login_throttles` を空にする（失敗の回数・ロックを持ち越さない）。
- TOTP は `support/totp.ts` が RFC 6238（SHA-1・30秒・6桁）で計算する。API は一度受理した区間のコードを拒否する（再利用の拒否）ため、
  `nextTotpCode` は同じ利用者の直前の区間と同じなら次の区間まで待つ（最大 30 秒）。そのためワーカーは 1 本。

### 4.2 時間の操作（テスト計画書 5.3）

実時間で通すのは TC-222（60秒）・TC-223（55〜60分）だけ。ほかは次の2層で再現する（`support/time.ts`）。

| 層                       | 手段                                                                                                                                              | 使いどころ                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| ブラウザの時計           | `installBrowserClock(page, at)`・`advanceBrowserClock(page, ms)`（Playwright の `page.clock`）                                                      | 失効の予告・20秒ごとの同期など、画面のタイマー                                                    |
| サーバー側の時刻（DB の列） | `ageSessions(ms, loginId?)`（セッションの最終操作・作成・絶対期限を過去へずらす）、`setInitialPasswordExpiry(loginId, at)`（72時間の境界）、`clearLoginThrottles()` | 無操作の失効（60分）、初期パスワードの期限切れ（TC-202）、15分ロックの解除。**E2E 専用 DB のみ** |

サーバーの時計そのものは操作しない（製品コードを変えない方針）。無操作の失効の判定はサーバー側の `last_activity_at` が基準なので、
ブラウザの時計だけを進めても失効しない。両方を組み合わせて使う。`ageSessions` などは初回のスモークでは未使用で、
工程E（TC-202・223 の短縮版）で実際の動作を確かめる。

## 5. 動作確認の結果（2026-11-24）

| 確認                                | 結果                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm e2e:setup`（koutei_e2e）      | 成功。マイグレーション 0001〜0009 を適用、アカウント 7・プロジェクト 3                                                                 |
| `pnpm e2e:setup --db=koutei_perf`   | 成功（DB の作成とマイグレーションのみ）                                                                                               |
| SMOKE-1 管理者：ログイン（TOTP）→ プロジェクト一覧 | 合格（Chrome）。3 プロジェクトが見える                                                                                    |
| SMOKE-2 担当者：ログイン → プロジェクト一覧        | 合格（Chrome）                                                                                                            |
| SMOKE-3 非メンバー：参加なしの案内                  | 合格（Chrome・Edge）                                                                                                      |
| TC-238 の下準備（ガントの棒を開いて Space・← →・Enter・Esc） | 下準備は動く（棒の選択・Space で「編集中」の通知）。**期待どおりに動かない**（下記の既知の問題 1）。`test.fail` で記録     |

実行時間：Chrome の 5 試験で約 2.6 分（初回は画面の開発サーバーの変換で、ログインが 12 秒前後かかる）。

## 6. 制約・既知の問題

1. **TC-238 の疑い（RV4-008 の回帰か）**：ガントの棒に焦点を置いて Space を押すと「編集中」の通知は出るが、続く ← → では通知も日付も変わらず、
   Enter でも確定されない（確定の API 呼び出しがない。Enter 時の焦点は `null`）。Esc の通知（「取り消しました」）も出ない。
   原因の推測（未検証）：`GanttView.tsx` の `installBarA11y` を呼ぶ `useEffect` の依存に `mapped` があり、編集に入って `onDragging(true)`
   で親が再描画されると、効果が付け直されてクロージャ内の `edit` が失われるのではないか。jsdom の単体試験（a11y.keyboard.test.ts）は
   再描画を伴わないため検出できない。再現条件：Chrome（最新）・admin・`/gantt?project=<E2Eガント試験>`・棒に `focus()` → Space → ArrowRight。
   **PMO へ報告し、debugger に不具合票を起票してもらう**（テスト担当は製品コードを直さない）。直ったら `test.fail` が「予想外に通った」と知らせる。
2. ログイン後の初回表示が遅い（Vite の開発サーバーの初回変換）。性能の測定には使わない（性能は NFR の試験で別に測る）。
3. 同じ利用者の TOTP は区間ごとに 1 回なので、ログイン自体を連続で試験するシナリオは 30 秒単位で待つ。ワーカー 1 本（直列）が前提。
4. `pg`・`@prisma/adapter-pg` はルートに無く、apps/api から借りている（`createRequire`）。`pnpm install` 後に apps/api の依存が入っていることが前提。
5. Prisma Client（`apps/api/src/generated/`）が未生成だと `e2e:setup` が失敗する。`pnpm typecheck` か `pnpm --filter @app/api prisma:generate` を先に。
6. DB の作成に PostgreSQL のスーパーユーザーのパスワードが要る（ルート `.env`）。CI で使う場合は E2E 用の DB を別途用意し、`--keep-db` で
   マイグレーションと初期データだけ入れる想定（工程K・stg では未検討）。
7. Edge は project の用意と SMOKE-3 の動作確認まで。TC-225（全シナリオを両ブラウザで）は工程E。
8. 変更履歴・お知らせ・CSV の標準データは未投入。スクリーンリーダー・実機（TC-224・234・245 など）は対象外（人の手配。判断待ち 7）。

### 6.1 実行結果に残る秘密の扱い（SECT-003）

失敗時のトレース・スクリーンショット・HTML レポート（`tests/e2e/.output/`）には、試験用のパスワード・TOTP のコード・登録コード、Cookie `__Host-sid`、CSRF トークンが残る（置き場所は git 管理外。本物の秘密ではないが書式は同じ）。
**docs・不具合票・チャットにトレースやレポート、`.state/accounts.json` を添付しない。** 必要な画面は、秘密が写っていないことを人が確かめた画像だけを使う。CI で成果物を保存するときは保持期間を短くする。
スクリーンショットを撮る試験は `.output/` に出す（git 管理の docs へ直接書かない。SECT-004）。DB の接続先はループバック以外のホストを止める（`--allow-remote-db`・`E2E_ALLOW_REMOTE_DB=1` で明示した場合のみ。SECT-002）。

## 7. 既存の試験への影響の確認（2026-11-24）

| コマンド | 結果 |
| -------- | ---- |
| `pnpm -r typecheck` | 成功（infra/cdk・packages/shared・apps/api・apps/web） |
| `pnpm lint` | 成功（同上） |
| `pnpm format:check` | 成功（.prettierignore に tests/e2e/.output・.state を追加） |
| `pnpm typecheck:e2e`（新設） | 成功 |

単体・結合の試験（`pnpm test`・`test:db`）は、製品コードを変えていないため実行していない（test-engineer の工程A で実施）。
