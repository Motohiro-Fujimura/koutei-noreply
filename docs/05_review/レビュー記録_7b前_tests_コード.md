# レビュー記録：7b 前の試験の道具と CI（負荷の道具の安全弁・ST-04／ST-07 の試験の資産・診断の設定・CI）（コードレビュー）

> レビュー担当はコードを変更していない。指摘のみ記録する。code-reviewer が docs/05_review/ に書き込めなかったため、発注者の了承（2026-11-29）を得て、報告の本文を PMO が保存した。

| 項目 | 内容 |
|------|------|
| 種別 | コードレビュー |
| レビュー日 | 2026-11-29 |
| 担当 | code-reviewer（記録の保存：PMO） |
| 対象範囲 | 未コミットの差分のうち次のもの。`tests/perf/support.ts`・`load.ts`・`render.ts`、`tests/perf/support.test.ts`・`vitest.config.ts`・`preflight.sh`（新規）、`package.json`（`test:perf`）、`.github/workflows/ci.yml`（check ジョブの tests/perf の手順。SEC-206）、`tests/eslint.config.js`（`**/*.mjs` の ignore）、`tests/e2e/specs/st04-log-secrets.spec.ts`・`playwright.st04.config.ts`・`st04-scan.mjs`・`specs/st07-widths.spec.ts`（新規）、`tests/security/`（README.md・run-diagnostics.sh・zap-stg.yaml・testssl-stg.args。shell と YAML の正しさだけ） |
| 仕様 | SEC-189・197・198・203・204・205・206（レビュー記録_ST-09-11_セキュリティ.md）、SECG-004・005、ST-04（NFR-013・TC-313）・ST-07・ST-11、非機能結果_7b前.md |
| 判定 | **条件付き合格**（重大 0・要修正 1：RVF-066・軽微 9・Nit 6・Info 1）。条件は RVF-066（ST-04・ST-07 の spec を、専用の実行のときだけ動くように閉じる）。安全弁（assertSafeTarget・perfFetch）の判定は正しく、ループバックの使い方（7a）は壊していない。CI の手順は初回で通る見込み。**再レビュー（2026-11-29）：合格**（RVF-066〜081 は OK。新しい指摘は Nit 3：RVF-083〜085。6 節） |

## 1. レビュー観点

- 安全弁の判定の正しさ。ループバック（7a の負荷の試験）を壊していないか
- 試験の十分さ（修正を外すと失敗するか）
- `**/*.mjs` の ignore の広さ。tests/ にほかに lint すべき .mjs があるか。代わりの方法の要否
- CI の手順が初回で通る見込み（作業ディレクトリ、pnpm の script、shell）
- ST-04 の spec の、値の JSON（試験用の秘密）の扱い。リポジトリ・ログ・出力に残らないか
- ST-04・ST-07 の「環境変数がなければ全件スキップ」が、通常の E2E の通しに影響しないか
- 診断の設定の shell・YAML の正しさ

実行した確認（コードは変更していない。外へは接続していない）：

| 確認 | 結果 |
|------|------|
| `pnpm test:perf` | 1 ファイル・31 件すべて合格（通信は 127.0.0.1 の仮のサーバーだけ） |
| `pnpm typecheck:perf`・`pnpm typecheck:e2e` | 合格 |
| `pnpm lint:tests` | 合格（`**/*.mjs` の ignore を含む設定で） |
| `prettier --check`（対象の全ファイル。ci.yml・package.json を含む） | 合格 |
| `tests/` の .mjs の数（node_modules を除く） | `tests/e2e/st04-scan.mjs` の 1 件だけ |
| `tests/e2e/support/env.ts` の読み込み時の副作用 | ポートの解釈だけ。`.env` が無い CI でも止まらない |
| 素の `fetch(` の残り（tests/perf） | `support.ts:59`（perfFetch の中）だけ |
| ルートの `typecheck` の中身 | 最後に `typecheck:perf` を含む。CI では前の手順で typecheck:perf がすでに走る（RVF-076） |
| `git check-ignore tests/perf/stg-target.env` | `.gitignore:37`（`*.env`）で無視される |
| YAML の構文（ci.yml・zap-stg.yaml） | 機械では確かめていない。目視では問題なし |

### 安全弁の判定の確認（support.ts:71-130）

- 最初にポートの拒否、次にループバック（`127.0.0.1`・`localhost`・`[::1]`）を環境変数を見ずに通す順は変わっていない。7a の `http://127.0.0.1:3200` は従来どおり通る。
- ループバック以外は、PERF_DENY_HOSTS（有効な要素・仮の値なし・FQDN の形）→ STG_FQDN（設定済み・形）→ 宛先と STG_FQDN の一致 → 拒否の一覧・prod の名前 → `--allow-remote` の一致 → stg の名前、の順に確かめる。どの段も通さない側に倒れており、通ってはいけない宛先が通る経路は見つからなかった。
- perfFetch の `redirect: 'manual'` は 3xx をそのまま返す。試験で転送先へ行かないことを確かめている。

### 修正を外すと試験が失敗するか（変異の机上の確認）

| 外す修正 | 失敗する試験 |
|----------|-------------|
| PERF_DENY_HOSTS の 0 件の拒否 | 失敗する |
| 仮の値の拒否 | 失敗する |
| PERF_DENY_HOSTS の FQDN の形 | 失敗する |
| STG_FQDN の未設定の拒否 | 成功のまま（形の検査の誤りの文も `/STG_FQDN/` に当たるため。実害なし） |
| STG_FQDN の形の検査（:104-106） | **成功のまま**（RVF-070） |
| 宛先と STG_FQDN の一致 | 失敗する |
| `redirect: 'manual'` | 失敗する |
| load.ts・render.ts で perfFetch を使うこと | **どの試験も失敗しない**（RVF-071） |

## 2. 指摘サマリ

| 重要度 | 件数 | 未対応 | 対応済 | 確認済 |
|--------|------|--------|--------|--------|
| 重大（Critical） | 0 | 0 | 0 | 0 |
| 要修正（Major） | 1 | 1 | 0 | 0 |
| 軽微（Minor・Nit） | 15（軽微 9・Nit 6） | 15 | 0 | 0 |
| Info | 1 | ― | ― | ― |

## 3. 指摘一覧

| 指摘ID | 重要度 | ファイル:行 | 問題 | 理由 | 修正案 | 関連 | 対応状況 | 再レビュー結果 |
|--------|--------|------------|------|------|--------|------|---------|---------------|
| RVF-066 | 要修正 | st04-log-secrets.spec.ts:19-20、st07-widths.spec.ts:14-15、playwright.st04.config.ts:13-17、playwright.config.ts:13 | スキップの条件が「環境変数があるか」だけで、2 つの spec は通常の設定にも入っている。PowerShell の窓に `$env:ST04_VALUES_FILE`・`$env:ST07_OUT` が残ったまま `pnpm e2e` を流すと、ST-04 が途中で走る（パスワードの変更・ロック・管理者の追加・429）。ST-07 も試験データを足す。`playwright.st04.config.ts` は対象の spec を絞っていない | 通常の E2E の結果を、原因の分かりにくい形で壊す（再実行に `e2e:setup` が要る） | ①通常の設定に `testIgnore` で st04・st07 を外す。②専用の設定で `testMatch` を絞る（st07 用も作る）。③spec のスキップの条件を「専用の設定の印」と「値のパス」の両方にする。④再実行の手順を直し、環境変数を消す手順を足す | ST-04、ST-07、TC-313 | 対応済 | 2026-11-29・OK |
| RVF-067 | 軽微 | tests/perf/render.ts:388-391 | `ctx.request.post`（APIRequestContext）は 3xx に従う（既定の maxRedirects 20）。307・308 なら本文（loginId・password）ごと転送先へ送る。別の origin の検出にも入らない | SEC-198・SEC-204 の対象に入っていない抜け | `maxRedirects: 0` にし、3xx は失敗として止める。security-auditor に SEC-198 の補足として伝える | SEC-198、SEC-204 | 対応済 | 2026-11-29・OK |
| RVF-068 | 軽微 | st04-log-secrets.spec.ts:19・35-39・471、playwright.st04.config.ts:13-17 | 試験用の秘密が残る場所が 3 つある。①`ST04_VALUES_FILE` の場所を確かめていない。②st04 の設定が trace・screenshot を受け継ぎ、失敗時に要求・応答が trace に残る。③`run.log` の置き場所と削除が手順に無い | ST-04 の目的に照らして、試験の道具が別の経路で値を残すのは筋が悪い（値は試験用の乱数） | ①リポジトリの中なら `tests/e2e/.output/` の下だけを許す。`mode: 0o600`。②trace・screenshot・video を off。③作業用の外のフォルダに置き、検索の後に消すと手順に書く | ST-04、NFR-013 | 対応済 | 2026-11-29・OK |
| RVF-069 | 軽微 | st04-log-secrets.spec.ts:20・35-39・470-471 | ①値の JSON は最後にしか書かれず、途中で落ちると検索できない。②空の値だとスキップされず最後に落ちる | 失敗した実行こそ確かめたい | ①`finally`（または afterAll）で保存する。②空も含めてスキップする | ST-04 | 対応済 | 2026-11-29・OK |
| RVF-070 | 軽微 | tests/perf/support.test.ts:83-93（:36-42） | STG_FQDN の形の試験は、形の検査を外しても成功する。ループバックに似た宛先を止める試験が無い | SEC-197 の後戻りを検出できない | ①誤りの文で段を区別する。②`127.0.0.2`・`0.0.0.0`・`10.0.0.1:3200`・`localhost.` を拒否する試験。③`--allow-remote` の末尾のドットの試験 | SEC-189、SEC-197 | 対応済 | 2026-11-29・OK |
| RVF-071 | 軽微 | tests/perf/load.ts・render.ts、tests/eslint.config.js | perfFetch を使っていることを確かめる仕組みが無い | 安全弁は全部の通信がそこを通って初めて効く | `perf/**/*.ts`（support.ts を除く）で素の `fetch` を `no-restricted-globals` で禁止する | SEC-198、SEC-206 | 対応済 | 2026-11-29・OK |
| RVF-072 | 軽微 | tests/perf/preflight.sh:14、support.ts:49-52 | 「同じ正規化」とあるが、preflight は途中の空白も消し、support.ts は前後だけ。CR の扱いも違う | 確認の道具が別の値に直して通すのは誤解を招く | preflight を「前後の空白・タブ・CR を除く」にし、コメントを事実に合わせる | SEC-197、SEC-205 | 対応済 | 2026-11-29・OK |
| RVF-073 | 軽微 | tests/eslint.config.js:15-16 | `'**/*.mjs'` の ignore は広い。今後足す .mjs も警告なく lint の外に出る | st04-scan.mjs は秘密の値を読むスクリプトで、型情報なしの規則だけでも効かせる価値がある | ignore をやめ、`.mjs` は `disableTypeChecked`・node の globals で lint する（少なくとも 1 件に絞る） | RVT7-014 | 対応済 | 2026-11-29・OK |
| RVF-074 | 軽微 | tests/security/run-diagnostics.sh:18・22 | ①`.diag-out` が無いと docker が root の持ち物で作り、ZAP・testssl が書き込めない。②Git Bash ではパス変換で壊れる | 診断の当日に手順が止まる | ①`mkdir -p .diag-out` と Linux では `-u "$(id -u):$(id -g)"`。②README に `MSYS_NO_PATHCONV=1` | ST-11 | 対応済 | 2026-11-29・OK |
| RVF-075 | 軽微 | tests/perf/README.md:38・102 | 安全弁の説明が古い | stg の正式測定の前提を取り違える | 今の判定の順に書き直し、`stg-target.env.example`・`preflight.sh`・`pnpm test:perf` への案内を足す | SEC-189 | 対応済 | 2026-11-29・OK |
| RVF-076 | Nit | .github/workflows/ci.yml:68-73 | `pnpm typecheck:perf` が前の `pnpm typecheck` と二重に走る | 害は無いが名前と合わない | 行を消して名前を直すか、残す理由をコメントに書く | SEC-206 | 対応済 | 2026-11-29・OK |
| RVF-077 | Nit | tests/perf/support.ts:107-109・119 | ①宛先の形の検査が一致の検査で代わられる。②`--allow-remote` を生の host と比べる | 読みにくい・誤りの文が分かりにくい | ①「多重の守り」とコメント。②正規化した値どうしで比べる | SEC-197 | 対応済 | 2026-11-29・OK |
| RVF-078 | Nit | tests/security/run-diagnostics.sh:10-12 | preflight と同じ規則の写しで、末尾のドットの扱いが違う | 写しが 3 か所でずれやすい | preflight に検証済みの値を出す機能を足すか、少なくとも sed を `s/\.$//` にそろえる | SEC-205 | 対応済 | 2026-11-29・OK |
| RVF-079 | Nit | tests/security/zap-stg.yaml:13-18 | ①logout の行は auth の行に含まれる。②`includePaths` が末尾の `/` の無い URL に当たらない | 読む人が迷う | ①行を消す。②`'\Q${STG_URL}\E(/.*)?'` | ST-11、SEC-192 | 対応済 | 2026-11-29・OK |
| RVF-080 | Nit | tests/perf/preflight.sh:11・17-20、support.ts:47 | ①`[a-z0-9]` がロケールで変わりうる。②長さの上限を見ていない | 結果は環境に依らず同じであるべき | ①`LC_ALL=C; export LC_ALL`。②必要なら長さの検査 | SEC-197 | 対応済 | 2026-11-29・OK |
| RVF-081 | Nit | tests/e2e/specs/st07-widths.spec.ts:18-22 | `measure.jsonl` に追記するだけで、2 回流すと混ざる。通常の通しに「スキップ 2」が出る | どの実行の記録か分からなくなる | 試験の初めに消す。RVF-066 の testIgnore で通常の通しのスキップも消える | ST-07 | 対応済 | 2026-11-29・OK |
| RVF-082 | Info | st04-scan.mjs、testssl-stg.args、zap-stg.yaml | 問題の無かった点：st04-scan.mjs は値を出さない。spec の `expect` は状態コードだけを比べる。testssl の引数は正しい。zap の report の `risks` の位置は正しい。preflight.sh の `set -f`・`IFS=','`・`grep … && fail` は正しい | ― | ― | ― | ― | ― |

## 4. 観点ごとの所見

- **安全弁**：判定は正しい。ループバックは環境変数を見ずに通るので、7a の負荷の試験は壊れていない。漏れは render.ts の `ctx.request.post` が 3xx に従う点（RVF-067）だけ。
- **試験の十分さ**：主な修正は、外すと試験が失敗する。例外は STG_FQDN の形の検査（RVF-070）と、perfFetch を使うこと自体（RVF-071）。
- **`**/*.mjs`**：いま lint から外れるのは 1 件だけだが、型情報を使わない設定で lint する方を勧める（RVF-073）。
- **CI**：手元で `test:perf`・`typecheck:perf`・`lint:tests`・`prettier --check` が通った。初回で通る見込み。typecheck:perf は二重に走る（RVF-076）。
- **ST-04 の秘密**：リポジトリ・標準出力・試験の結果の文には値は出ない。残りうるのは値の JSON の置き場所と、失敗したときの trace（RVF-068）。
- **通常の E2E への影響**：環境変数が残ると、全件の通しの途中で ST-04・ST-07 が走る（RVF-066）。

## 5. 判定

**条件付き合格**。RVF-066（要修正）を直すこと。軽微のうち RVF-067・068・070 は、7b の stg の正式測定と ST-04 の再実行の前に直すことを勧める。それ以外は条件にしない。

- 権限で拒否された操作は 2 つ（記録ファイルの書き込み、`cat` で 4 ファイルをまとめて読む操作）。やり直さず、後者は Read で読み直した。

## 6. 再レビュー（2026-11-29。qa-engineer の対応の確認）

### 6.1 実行した確認

| 確認 | 結果 |
|------|------|
| `pnpm test:perf` | 1 ファイル・40 件すべて合格 |
| `pnpm typecheck:perf`・`pnpm typecheck:e2e` | 合格 |
| `pnpm lint:tests` | 合格（`.mjs` を型情報なしの設定で lint。perf の素の `fetch` の禁止も有効） |
| `prettier --check tests .github package.json` | 合格 |
| 通常の設定の `--list`（chrome） | 94 件・27 ファイル。st04・st07 は 0 件 |
| `playwright.st04.config.ts` の `--list` | 1 件（`st04-log-secrets.spec.ts`）だけ |
| `playwright.st07.config.ts` の `--list` | 1 件（`st07-widths.spec.ts`）だけ |

### 6.2 指摘ごとの確認

| 指摘ID | 結果 | 確認の内容 |
|--------|------|-----------|
| RVF-066 | **OK** | 通常の設定の `testIgnore` で st04・st07 を外した。専用の設定は `testMatch` で 1 件に絞り、`E2E_DEDICATED` の印を立てる。spec のスキップの条件は「印」と「空でない値のパス」の両方（二重の守り）。非機能結果_7b前.md 5 章の再実行の手順は専用の設定を使う形になり、環境変数とファイルの削除も入った。tests/e2e/README.md にも案内がある |
| RVF-067 | OK | `render.ts` に `maxRedirects: 0`。3xx は `status() !== 200` で止まる |
| RVF-068 | OK | 値のパスはリポジトリの中なら `tests/e2e/.output/` の下だけ。`mode: 0o600`。st04 の設定で trace・screenshot・video を切った。手順に「リポジトリの外に置き、検索の後に消す」が入った（範囲の細かな点は RVF-083） |
| RVF-069 | OK | `try … finally { save() }` で保存する。空の値はスキップ |
| RVF-070 | OK（一部の対応） | 誤りの文で段を区別する。ループバックに似た宛先 5 種、`--allow-remote` の正規化、前後のタブ・CR、途中の空白・改行の試験が入った。STG_FQDN の空の判定の書き換えは見送り（RVF-085。安全側のずれ） |
| RVF-071 | OK | `no-restricted-globals`（`fetch`。perf の ts、support.ts を除く） |
| RVF-072 | OK | `normalizeFqdn` と preflight の `norm` は、どちらも「前後の空白・タブ・CR を除き、小文字にし、末尾の `.` を 1 つだけ除く」 |
| RVF-073 | OK | `.mjs` の ignore をやめ、`disableTypeChecked` と node の globals で lint する |
| RVF-074 | OK | 表示するコマンドに `mkdir -p .diag-out &&`、Linux では `-u "$(id -u):$(id -g)"`。README に `MSYS_NO_PATHCONV=1` |
| RVF-075 | OK | tests/perf/README.md を今の判定の順・preflight・`pnpm test:perf` などに合わせた |
| RVF-076 | OK | ci.yml の手順は `pnpm test:perf` だけになった |
| RVF-077 | OK | `--allow-remote` は正規化した値どうしで比べる |
| RVF-078 | OK（最小の対応） | run-diagnostics.sh の正規化を preflight と同じ形に揃えた |
| RVF-079 | OK | 重複した 1 行を消し、`includePaths` を `'\Q${STG_URL}\E(/.*)?'` にした |
| RVF-080 | OK | preflight.sh に `LC_ALL=C; export LC_ALL`。長さの上限は任意で見送り |
| RVF-081 | OK | st07 の始めに `measure.jsonl` を消す。通常の通しの「スキップ 2」は消えた |

### 6.3 新しい指摘

| 指摘ID | 重要度 | ファイル:行 | 問題 | 理由 | 修正案 | 関連 | 対応状況 | 再レビュー結果 |
|--------|--------|------------|------|------|--------|------|---------|---------------|
| RVF-083 | Nit | st04-log-secrets.spec.ts:37、playwright.config.ts:16 | 許す範囲が `tests/e2e/.output/` の下すべてで、実行の始めに消される `test-results/` や `report/` も入る | 検索の前に値の一覧が消えて、手順が止まりうる | 許す範囲を `tests/e2e/.output/st04/` に絞る | ST-04 | 未対応 | |
| RVF-084 | Nit | st04-log-secrets.spec.ts:61-62 | `mode: 0o600` は新しく作るときだけ効く。Windows では実質効かない | 権限の約束と実際の動きがずれうる | 書く前に消す、または `chmodSync` を足す。Windows では置き場所と削除で守ると書く | ST-04、RVF-068 | 未対応 | |
| RVF-085 | Nit | tests/perf/support.ts:105 | STG_FQDN の空の判定だけ `.trim()` を使い、`normalizeFqdn`・preflight と除く文字の範囲が違う（安全側のずれ） | 「preflight と同じ規則」と完全には一致しない | `normalizeFqdn` の結果で空を判定する | SEC-197、RVF-070・072 | 未対応 | |

### 6.4 再レビューの判定

**合格**。条件だった RVF-066 は直った。RVF-067〜081 も OK。新しい指摘は Nit 3 件（RVF-083〜085）で、どれも条件にしない。今回、権限で拒否された操作はない。
