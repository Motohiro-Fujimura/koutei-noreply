# tests/e2e（E2E 試験の基盤。工程D）

Playwright で、実ブラウザ（Chrome・Edge）から画面を操作して業務シナリオ（TC-201〜）を確かめます。
構成・DB・アカウント・時間の操作の詳細は `docs/07_test/E2E基盤.md` を見てください。

## 前提

- Node.js 24、PostgreSQL 17（サービスが動いていること）、Google Chrome（Edge の試験をするなら Microsoft Edge）。
  Playwright 同梱のブラウザの取得は不要です（PC のブラウザを使います）。
- `pnpm install` 済み。`apps/api/.env` がある（`scripts\db-setup-dev.ps1` が作る。DB ロールのパスワードを借りるだけで、書き換えません）。
- 一度だけ：`pnpm --filter @app/api prisma:generate`（Prisma Client の生成。`pnpm typecheck` でも生成されます）。
- DB の作成にスーパーユーザーのパスワードが要ります。ルートの `.env` の `PG_SUPERUSER_PASSWORD`（すでにあれば何もしなくてよい）か、
  環境変数 `PG_SUPERUSER_PASSWORD`。値は表示されません。

## 実行手順（PowerShell）

作業フォルダ（`ClaudeCode_Secretary`）で実行します。

```powershell
# 1. 試験用 DB（koutei_e2e）を作り直して、アカウントとデータを入れる（毎回の実行の前に行う）
pnpm e2e:setup

# 2. E2E を実行する（API と画面は自動で起動・停止します）
pnpm e2e                     # Chrome
pnpm e2e:edge                # Edge（TC-225 で使う）

# 一部だけ
pnpm e2e specs/smoke         # スモークだけ
pnpm e2e -g "TC-238"         # 名前で絞る

# 結果の HTML レポート
pnpm exec playwright show-report tests/e2e/.output/report

# 実時間の試験（TC-223 の 70 分放置。約 72 分。他の試験と同じ DB・ポートを使うので同時に動かさない）
$env:E2E_REAL_TIME = '1'
pnpm e2e -g "TC-223 実時間"
Remove-Item Env:E2E_REAL_TIME
```

- 型の検査：`pnpm typecheck:e2e`・lint：`pnpm lint:tests`（ルートの `pnpm lint`・`pnpm typecheck` にも含まれます）
- 実行中に使うポートは API 3100・画面 5273 です（開発用の 3000・5173 とは別。開発用のサーバーが動いていても邪魔しません）。
  変えるときは環境変数 `E2E_API_PORT`・`E2E_WEB_PORT`。
- 画面を見ながら動かすとき：`pnpm e2e --headed`、手順を一つずつ：`pnpm e2e --debug`。

### pnpm が使えないとき

`pnpm` が PowerShell で見つからない場合は、プロジェクトの中のコマンドを直接使います（作業フォルダで）。

```powershell
# 1. DB の作り直し（apps\api から tsx で実行）
cd apps\api
.\node_modules\.bin\tsx.CMD ..\..\tests\e2e\setup\setup.ts
cd ..\..

# 2. E2E の実行
.\node_modules\.bin\playwright.CMD test -c tests\e2e\playwright.config.ts --project=chrome
```

## 実行結果に残る秘密（扱いの注意）

失敗時のトレース・スクリーンショット・HTML レポート（`tests/e2e/.output/`）、`.state/accounts.json`、`.env.e2e` には、
試験用のパスワード・TOTP のコード・登録コード、Cookie `__Host-sid`、CSRF トークンが残ります（本物の秘密ではありませんが、同じ書式です）。
**docs や不具合票にトレース・レポート・`.state` の中身を添付しない**でください（必要な画面は、秘密が写っていないことを人が確かめた画像だけを使う）。
CI で成果物を保存するときは、保持期間を短く（数日）します。`.output/`・`.state/`・`.env.e2e` は git 管理外です（コミットしない）。
DB の接続先は、ループバック（localhost・127.0.0.1・::1）以外のホストは止まります。意図した接続先のときだけ `--allow-remote-db`（または `E2E_ALLOW_REMOTE_DB=1`）を付けます。

## 試験用アカウント

`pnpm e2e:setup` が実行のたびに乱数で作ります（本物の秘密ではありません）。値は `tests/e2e/.state/accounts.json`（git 管理外）にあります。
試験コードでは `accounts.admin` のように参照し、`loginAs(page, 'admin')` でログインします。

| キー         | ログイン ID     | 役割   | 内容                                                    |
| ------------ | --------------- | ------ | ------------------------------------------------------- |
| `admin`      | `e2e-admin`     | 管理者 | TOTP 登録済み。全プロジェクトが見える                   |
| `adminFresh` | `e2e-admin-new` | 管理者 | 初期パスワード（72時間）＋登録コードあり。TC-201 用     |
| `memberA`    | `e2e-member-a`  | 担当者 | 主要・第二・ガントの各プロジェクトのメンバー            |
| `memberB`    | `e2e-member-b`  | 担当者 | 主要プロジェクトのメンバー                              |
| `viewer`     | `e2e-viewer`    | 閲覧者 | 主要・ガントのメンバー                                  |
| `outsider`   | `e2e-outsider`  | 担当者 | どのプロジェクトにも入っていない                        |
| `disabled`   | `e2e-disabled`  | 担当者 | 無効化済み                                              |

## 書き方の約束

- 試験は `specs/` に `*.spec.ts` で置き、`import { test, expect } from '../fixtures/index.js'` を使う。試験名に `[TC-xxx]` を入れる。
- 画面の文言・ロールで要素を選ぶ（`getByRole`・`getByLabel`）。CSS の選択は、部品が役割を持たないとき（ガントの棒など）だけ。
- DB を直接変える操作（時刻の操作・データの巻き戻し）は `support/db.ts`・`support/time.ts` の関数だけを使い、**試験の最後に元へ戻す**。
  E2E 専用 DB 以外には接続できません（`assertE2eDatabase`）。
- 同じ利用者の TOTP は 30 秒の区間ごとに 1 回しか使えません。ログインは `loginAs`（2回目以降は Cookie を再利用）を使い、
  ログイン自体を試験するシナリオは `submitLogin`・`submitMfaCode` を使う。ワーカーは 1 本（並列にしない）。

## 困ったとき

| 症状                                                                | 対処                                                                                  |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `試験用データがありません`／`.env.e2e がありません`                 | `pnpm e2e:setup` を実行する                                                           |
| `DB の作成にはスーパーユーザーのパスワードが要ります`               | ルートの `.env` の `PG_SUPERUSER_PASSWORD`、または環境変数で渡す                       |
| `Port 3100 / 5273 is already used`                                  | 前の実行が残っている。該当のプロセスを止めるか `E2E_API_PORT`・`E2E_WEB_PORT` を変える |
| ログインが「一時的に停止」になる                                    | 失敗の繰り返しでロックされた。各試験の前に自動で消すが、手で試したときは `pnpm e2e:setup` |
| 初回が遅い                                                          | 画面の開発サーバーが初回に変換するため。2回目以降は速い                               |

- ST-04（エラーのログに秘密がないこと）・ST-07（画面の幅）は、通常の `pnpm e2e` には入りません（`testIgnore`）。専用の設定 `playwright.st04.config.ts`・`playwright.st07.config.ts` で、環境変数（`ST04_VALUES_FILE`・`ST07_OUT`）を付けたときだけ動きます。手順は `docs/07_test/非機能結果_7b前.md` 5 章。終わったら環境変数・採取したファイルを消してください。
