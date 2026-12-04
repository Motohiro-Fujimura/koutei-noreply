# 診断の設定（ZAP・testssl.sh。ST-11・NFR-007・NFR-011）

stg の FQDN（AR-03。未定）を環境変数で受け、本番（AR-04。未定）を拒否する。値はこのリポジトリに書かない。使い方と手順は `docs/09_release/負荷・診断の宛先設定.md`。置き場所は性能・診断の準備.md 2.4 に合わせて `tests/security/`（SEC-201。PMO 判断で `infra/diagnostics/` から移した）。

| ファイル | 内容 |
| -------- | ---- |
| `run-diagnostics.sh` | 宛先の確認（`tests/perf/preflight.sh`）→ testssl.sh または ZAP の起動コマンドを**表示**する（実行は人が確認してから。Docker を自分では起動しない） |
| `zap-stg.yaml` | ZAP の Automation Framework の計画。宛先は `${STG_URL}`（`https://<STG_FQDN>`）。能動の診断は強度 Low・同時 1・間隔 200ms（約 300〜400 回/分）。スパイダーは同時 1 |
| `zap-prelim-auth.yaml` | **予備診断用**（ST-03。開発環境の koutei_perf のみ）。zap-stg.yaml を基に、宛先を `${ZAP_TARGET}`（`http://host.docker.internal:3300`＝ホストの 127.0.0.1:3300）に置き換えたもの。OpenAPI の取り込み・スパイダー・能動の診断。能動の診断の強度・同時数・間隔は stg 用と同じ |
| `zap-prelim-run.mjs` | 予備診断の起動の補助。ログインして Cookie・CSRF を得て、ZAP の API で Replacer に入れ（YAML に秘密を書かない）、計画を実行し、全履歴（HAR）を `.diag-out/` に出す |
| `testssl-stg.args` | testssl.sh の引数（宛先は含まない。run-diagnostics.sh が表示するコマンドで渡す） |

表示されるコマンドは、**リポジトリの最上位で**実行する前提（`$(cat tests/security/testssl-stg.args)` と `$PWD` を使うため）。

## 認証系の診断は別の計画にする

`zap-stg.yaml` は、`/api/v1/auth/*`（ログイン・MFA・パスワード・再認証）と `logout` を `excludePaths` で外してある。理由は、ログイン系の回数制限（1 分 20 回）と 5 回失敗で 15 分のロックに当たり、アカウントを壊すため。認証系の診断（ログイン後の診断を含む）は、診断の許可が出てから、**別の計画ファイル**（例：`zap-stg-auth.yaml`）で、専用アカウントと低い速さで行う。ロックの試験は TC-308。

## 予備診断で「範囲外への要求 0 件」を確かめる

能動の診断の前に、受動だけの予備診断（スパイダー＋受動）を行い、次を確かめて、テスト結果報告書に記録する（値は書かない）。

1. ZAP の履歴（またはレポートの対象の一覧）を開き、宛先（`STG_URL` のホスト）以外のホストへの要求が **0 件**であること。
2. `/api/v1/auth/` 以下への要求が **0 件**であること（`excludePaths` が効いている）。
3. 0 件でなければ止め、`includePaths`・`excludePaths` を直してやり直す。

## 診断の出力

`run-diagnostics.sh` が表示する起動コマンドは、先頭に `mkdir -p .diag-out` を含む。Linux では `-u "$(id -u):$(id -g)"` が付く（出力ファイルの持ち主を自分にする）。**Git Bash（Windows）で `docker run` の `-v` の `/zap/...` などがパスとして変換されて失敗するときは、コマンドの前に `MSYS_NO_PATHCONV=1` を付ける**（例：`MSYS_NO_PATHCONV=1 docker run ...`）。

出力は `.diag-out/`（`.gitignore` 済み）。ZAP の報告には要求と応答の証拠が入り、testssl の JSON には stg の FQDN・IP が入る。コミット・チャット・チケットに貼らない。診断が終わり報告を書いたら、`.diag-out/` と ZAP のセッションを消す（`docs/09_release/stgのE2E用アカウント手順書.md` 5 章）。

## イメージの固定（案）

イメージは版の名前（タグ）ではなく、`@sha256:` のダイジェストで固定する（タグは付け替えられる）。起動コマンドは `ghcr.io/zaproxy/zaproxy@sha256:<ダイジェスト>`・`drwetter/testssl.sh@sha256:<ダイジェスト>` の形で表示する。ダイジェストの値は下の表のとおり（予備診断の前に `docker pull ghcr.io/zaproxy/zaproxy:stable` で取得し、記録した）。正式診断の前に、公式のレジストリで確かめ直して表を更新する（`stable` は付け替えられる）。

| イメージ | ダイジェスト | 取得日 | 大きさ |
| -------- | ------------ | ------ | ------ |
| `ghcr.io/zaproxy/zaproxy:stable`（ZAP 2.17.1） | `sha256:d0fa70b1d435b883ed66ab97f8b50a5406dc75e9fbaeef80a8884293c8f9437c` | 2026-12-04（予備診断 ST-03） | 約 3.5 GB |
| `drwetter/testssl.sh` | （空欄。取得していない） | ― | ― |
