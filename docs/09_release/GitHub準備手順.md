# GitHub 準備手順（非公開リポジトリの作成と、初回の push・CI の確認）

> 対象：7b の S0（テスト計画書_7b.md の ST-01・AR-01）。作成者：devops-engineer。作成日：2026-11-29。
> **この文書は手順だけ。** GitHub のリポジトリ・アカウントの作成、`git remote add`、`git push` は、発注者の明示の承認のあとに行う（運営規程）。本書の作成時には、どれも実行していない。
> 秘密の値は書かない。出てくるのは Secrets の「名前」だけ（今の workflow は Secrets を使わない）。
> 役割：**[発注者]** は GitHub の画面での作業。**[PMO]** は、発注者の承認のあとに、手元の端末で行う作業。
> **コマンドは Git Bash で実行する**（1 章・3 章。PowerShell・cmd では動かない。`awk`・`sort`・`grep` は Git Bash のものを使う。`awk` は gawk）。コマンドは、リポジトリの直下（`ClaudeCode_Secretary` フォルダ）で実行する。
> 版：v0.3。反映済みの指摘：RVF-041〜050・052〜062、SEC-165〜185（記録：`docs/05_review/`）。

## 0. 前提と、先に知っておく点

| 項目 | 内容 |
|------|------|
| リポジトリ | **非公開（Private）**。名前は発注者が決める（例：`koutei`）。以下 `<OWNER>/<REPO>` |
| ブランチ | 手元の既定は `main`（確認済み）。GitHub 側の既定も `main` にする |
| Secrets | 使わない（`ci.yml`・`infra.yml`・`base-image-check.yml` に `secrets.` の参照なし。`GITHUB_TOKEN` も明示では使わない）。AWS の資格情報は渡さない |
| ARM64 ランナー | `ubuntu-24.04-arm` は非公開リポジトリの標準のランナーとして一覧にある。**無料の枠の中で使える**（GitHub Free は月 12 USD 分の「込みの利用額」。arm64 は 1 分 0.005 USD、x64 は 0.006 USD）。枠を超えると課金になるので 2.5 で上限を 0 にする |
| プランによる制限 | **GitHub Free の非公開リポジトリでは、ブランチ保護（保護ルール）が使えない**（公式の説明：Free は公開のみ。非公開は Pro・Team 以上）。**environment の承認者（required reviewers）は、非公開では Enterprise が要る見込み（要確認。Pro・Team でも使えない可能性がある。SEC-170）**。公式の説明と画面で発注者が確かめる。2.2 に代替を書く |

## 1. 作る前の確認（[PMO]・手元。リモートがまだ無い状態で行う）

目的：`.env`・鍵・トークンが、今の作業ツリーにも **全履歴** にも入っていないこと。1つでも出たら作成を止め、発注者へ報告する（履歴の書き換えは破壊的なので、承認なしにはしない）。

- **合格の条件：1・2・3 は出力が空。6・7 は各項の合格の条件による**（5 は件数・一覧を見るもの）。
- **値は画面に出さない。** 出すのは、パターンの名前・ファイル名・コミットの短いハッシュだけ。AI のセッションの記録・端末の履歴・commit-log に、秘密が残らないようにするため（SEC-165）。
- **`git log --all` を使う検査（2・3・4・5 の一部）は、全履歴を読む操作。発注者の承認を得てから実行する**（SEC-166）。作業ツリーだけを見る 1 は、承認なしでよい。

```bash
git remote -v                      # 何も出ない（まだリモートが無い）こと
git status --short                 # 未コミットの変更を把握する（push されるのはコミット済みだけ）
git rev-parse HEAD                 # ★検査する HEAD の SHA。控える（SEC-167。9 と 3 章で使う）
```

1. 追跡されている秘密らしいファイル、および .gitignore にかかるのに追跡されているファイル（出力が空であること。`.env.example` だけは可）

```bash
git ls-files -ci --exclude-standard
git ls-files | grep -iE '(^|/)\.env|\.pem$|\.key$|\.p12$|\.pfx$|\.tfstate|\.tfvars$|\.npmrc$|id_rsa|id_ed25519|(^|/)secrets/'
```

2. **全履歴**のファイル名（[発注者の承認が要る]）。消したファイルも見つかる。(a) 秘密らしい名前、(b) いまの `.gitignore` にかかる名前、の 2 つ（出力が空であること）

```bash
# (a)
git -c core.quotePath=false log --all --diff-merges=first-parent --name-only --format= | sort -u | grep -iE '(^|/)\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|\.tfstate|\.tfvars$|\.npmrc$|id_rsa|id_ed25519|(^|/)secrets/|\.zip$|\.bundle$'
# (b) 履歴に入ったことのあるファイルのうち、いまの .gitignore が無視するもの（追跡中でなくても、過去に入っていれば出る）
git -c core.quotePath=false log --all --diff-merges=first-parent --name-only --format= | sort -u | grep -v '^$' | git check-ignore --no-index --stdin
```

   - (b) は空の行を `grep -v '^$'` で除く。空の行が `git check-ignore --stdin` に渡ると `fatal`（終了コード 128）で止まり、出力が空なのに合格に見えてしまう（RVF-057）。**`fatal` が出たら合格にしない**（原因を直して流し直す）。出力が空で、`fatal` が無いときだけ合格。

   - (b) に `.env.example` など、意図して入れているものが出たら、1 件ずつ理由を発注者に報告する（出ること自体は異常ではないが、「空」にならないので判断を仰ぐ）。

3. **全履歴の内容**（[発注者の承認が要る]）。追加された行だけを見て、**値は出さず、パターン名・ファイル・コミットだけを出す**。大文字小文字は区別しない。引用符なしの `KEY=値` も拾う。出力が空であること。

```bash
git -c core.quotePath=false log --all -p --diff-merges=first-parent --no-color --format='@@C %h' | awk '
function chk(name, re) { if (l ~ re) seen[name "\t" f "\t" c] = 1 }
/^@@C /             { c = $2; inh = 0; next }
/^diff --git /      { inh = 0; next }
/^@@ /              { inh = 1; next }
!inh && /^\+\+\+ /  { f = substr($0, 7); next }
inh && /^\+/        { l = tolower(substr($0, 2))
  chk("秘密鍵",           "-----begin [a-z ]*private key( block)?-----")
  chk("AWSキーID",        "(akia|asia)[0-9a-z]{16}")
  chk("aws_secret",       "aws_secret_access_key[ \t]*[:=]")
  chk("GitHubトークン",   "(gh[pousr]_[a-z0-9]{30,}|github_pat_[a-z0-9_]{20,})")
  chk("npmトークン",      "npm_[a-z0-9]{30,}")
  chk("Slack",            "(xox[abprs]-[a-z0-9-]{10,}|hooks\\.slack\\.com/services/)")
  chk("JWT",              "eyj[a-z0-9_-]{10,}\\.eyj[a-z0-9_-]{10,}\\.[a-z0-9_-]{10,}")
  chk("Bearerトークン",   "bearer[ \t]+[a-z0-9._~+/=-]{20,}")
  chk("sk-型のキー",      "sk-[a-z0-9]{20,}")
  chk("接続文字列",       "[a-z][a-z0-9+.-]*://[^:/ \t@]+:[^@ \t]+@")
  chk("Argon2ハッシュ",   "\\$argon2(id|i|d)\\$")
  chk("KEY=値",           "[a-z0-9_]*(secret|password|passwd|token|api[_-]?key|private[_-]?key)[a-z0-9_]*[\x27\"]?[ \t]*[:=][ \t]*[\x27\"]?[^ \t\x27\"$<{]{8,}")
}
END { for (k in seen) print k }' | sort
```

   - 出力は「パターン名 ⇥ ファイル ⇥ コミット」だけ（偽の値だけの diff で確認済み：値は出ない）。ファイルの見出し（`+++ `）と本文を状態で分けている（`diff --git`・`@@C ` で見出し、`@@ ` から本文。本文の `+` の行だけを検査する。中身が `++ ` で始まる行も本文として検査する。RVF-056）。`--diff-merges=first-parent` で、マージで入れた行も見る（RVF-058）。`core.quotePath=false` で、日本語のファイル名が `\343…` にならない（RVF-060）。JSON の `"password": "…"` の形も拾う（RVF-055）。PGP の秘密鍵と `Bearer` のトークンも型に含む（RVF-061）。TOTP の秘密は、`KEY=値` の型（名前に secret・token を含む）で拾う。
   - **Argon2 のハッシュや、試験用のパスワードの名前（`password`・`secret` を含む変数名）は当たるのが普通。** 当たった組を、次の 4 で 1 件ずつ「試験用の値」と確かめ、確かめた結果を記録する。確かめられない組は、本物として扱う。

4. **当たったものが試験用の値だと確かめる手順**（[発注者] が自分の画面で見る。**AI のセッションには値を出さない**）
   1. 当たったファイルとコミットを控える（3 の出力）。
   2. ファイルの場所を見る：`tests/`・`test/`・`docs/`・`*.test.ts`・`seed`・`fixtures` の下か。アプリの設定・`infra/`・`scripts/` の本番寄りの場所なら、本物の疑いが強い。
   3. 値の中身は、発注者がエディタで開いて見る（`git show <コミット>:<ファイル>` を、自分の端末で、AI のセッションの外で）。
      - 名前や値に `test`・`dummy`・`example`・`changeme`・`localhost`・`password123` のような**明らかに仮の語**がある。
      - 接続文字列のホストが `localhost`・`127.0.0.1`・`example.*`・`.invalid`・CI の使い捨ての DB で、パスワードが仮の語。
      - **Argon2 のハッシュ**：試験の中で作られた（`hash()` の結果を書いた）もので、元のパスワードが試験用の語だと分かる。**開発・運用の DB から取り出した可能性があるものは、本物として扱う**。
      - 鍵・トークンの型（秘密鍵・AWS・GitHub・npm・Slack・JWT・sk-）は、仮の語だと確かめられない限り本物として扱う。
   4. **本物の疑いが 1 件でもあれば、作成と push を止める**。値の失効（ローテーション）が先。履歴からの除去は 5 章。
   5. 「試験用」と確かめた組は、（パターン名・ファイル・コミット・確かめた人・日付）を、1 章の結果の記録に残す。値は書かない。
   - 行番号と変数名だけを見たいときは、値を伏せて出す：`git show <コミット>:<ファイル> | grep -n -i -E 'password|secret|token|api[_-]?key' | sed -E 's/^([0-9]+:[^:=]*[:=]).*/\1 <伏せ>/; t; s/^([0-9]+:).*/\1 <伏せ>/'`（行番号と、最初の `:`・`=` までだけが残る。`:`・`=` が無い行は行番号だけ。偽の値の行で、値が出ないことを確認済み。SEC-184 (2)・RVF-064）

5. 作業者・コミッターのメールアドレス（[発注者の承認が要る]。**値は出さず、ドメインと件数だけ**を見る。SEC-168）

```bash
# (a) 作者・コミッターのドメイン別の件数（%ae と %ce の両方）
git log --all --format='%ae%n%ce' | sed 's/.*@//' | sort | uniq -c
# (b) 現在のファイルの中のメールの型（ドメイン別の件数）
git grep -I -h -o -i -E '[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+' | sed 's/.*@//' | tr 'A-Z' 'a-z' | sort | uniq -c
# (c) ファイルの中の、Windows のユーザー名を含む絶対パスがあるファイル（ファイル名だけ）。<Windowsユーザー名> は発注者が読み替える
git grep -I -l -i -E 'Users[\\/]+<Windowsユーザー名>'
```

   - 合格の目安：(a)(b) に、会社・個人のドメインが無い（出てよいのは `users.noreply.github.com`・`example.*`・`.invalid`・`anthropic.com`〔Co-Authored-By〕）。**出たら、6 章の決定 1（受け入れる。共有前に書き換える条件つき）に照らして記録する**。
   - (c) に出るファイル（今は `.claude/settings.json`・`docs/07_test/E2E結果_7a.md`・`docs/07_test/棚卸し結果.md` の見込み）は、6 章の決定 1 の条件のときに一緒に直す。

6. 大きなファイル・不要な生成物が入っていないこと

```bash
git count-objects -vH | grep size-pack
git rev-list --objects --all | git cat-file --batch-check='%(objecttype) %(objectname) %(objectsize) %(rest)' | awk '$1=="blob" && $3>5000000' | sort -k3 -n -r | head
```

7. 作業ツリーが無視している秘密の場所（`.gitignore` の確認。`apps/api/secrets/` などが追跡外であること）

```bash
git check-ignore -v .env apps/api/secrets/x.key
```

8. 手元で CI と同じ確認を通しておく（任意。Docker は使わない）

```bash
bash docker/check-app-check-syntax.sh
pnpm install --frozen-lockfile && pnpm format:check && pnpm lint && pnpm typecheck && pnpm test
```

9. **検査した SHA の確定**：最後に `git rev-parse HEAD` をもう一度実行し、冒頭で控えた SHA と同じことを確かめる。違えば（検査のあとにコミットが増えた）、1 章をやり直す。**この SHA を、発注者への承認の材料（3 章）に入れる**。

合格の目安：1・2・3 は出力が空（3 は 4 で試験用と確かめた組を除く）、5 は発注者が了承、6 に 5 MB 超がない。

## 2. 非公開のリポジトリの設定（[発注者]。GitHub の画面）

### 2.0 アカウント（リポジトリを作る前に）

- **2 段階認証（2FA）がオン**であること（Settings → Password and authentication）。パスキーか認証アプリ。
- **GitHub App・OAuth App の確認**：Settings → Applications で、過去に許可したアプリを見る。**「All repositories」の権限を持つもの**は、新しい非公開リポジトリにも自動でアクセスできる。不要なものは取り消す。必要なものは「Only select repositories」に絞る（このリポジトリは含めない）。
- 3.1 のメールの設定（「Keep my email addresses private」）は、6 章の決定 1 のとおり、初回の push の前に行う（オンにする）。

### 2.1 作成

1. GitHub にログイン → 右上の「＋」→ **New repository**。
2. Owner と Repository name を決める。**Visibility は Private**。
3. **「Add a README」「.gitignore」「license」は全部オフ**（空で作る。手元の履歴と衝突させない）。
4. **Create repository**。表示された URL（`https://github.com/<OWNER>/<REPO>.git`）を PMO に伝える。**トークン・パスワードは PMO に渡さない**（push の認証は 3 章のとおり発注者の端末で行う）。

### 2.2 保護ルール（Settings → Branches / Rules）

プランが Pro・Team 以上の場合（画面に Add rule／Rulesets が出る）：

- 対象 `main`。**Require a pull request before merging**（承認 1 件以上）、**Require status checks to pass**（下の 5 つを必須に。初回の CI が一度動いたあとでないと選べない）、**Block force pushes**、**Restrict deletions**。
- 必須にするチェック名：`lint・型検査・単体試験・ビルド`、`DB（マイグレーション適用・ドリフト検査・権限の試験）`、`画面の CSP 確認（実ブラウザ。RV7-005 (d)）`、`コンテナイメージのビルドと検査（x86_64。push はしない。SEC-115）`、`コンテナイメージのビルドと検査（arm64。push はしない。SEC-115）`（infra は paths 条件のため必須にしない）。
- 初回の push は **PMO が `main` へ直接行う**ため、保護ルールは **初回の push の後に有効にする**（先に有効にすると push が拒否される）。

GitHub Free の非公開リポジトリ（保護ルールが使えない）の場合の**代わりの統制（3 層。監査記録 ST-01 セキュリティの 4 章。SEC-171）**：

1. **送る前に防ぐ**
   - `git push` は毎回、人の承認（ask）のままにする。
   - 初回のあと、PMO は `main` へ直接送らず、作業ブランチだけに送る。
   - 任意：手元の pre-push フックで、`main` への送信と fast-forward でない更新を拒否する（導入は承認のうえ）。
   - **運用（SEC-179）**：PMO は、git の push を **Bash の道具でだけ**行い、**PowerShell の道具では git の書き込みの操作（push・commit・remote の変更など）をしない**。deny は Bash の道具の書き方に対するもので、PowerShell の道具には効かないため。
   - **PowerShell の側の禁止を足した**（発注者の決定。2026-11-29。PMO が `.claude/settings.json` に設定済み）。deny：push の強制・削除・ミラー・タグ・`--all`・`--prune`・`--follow-tags`・`:main`・`:refs/`・`:v`・`-C`・`-c`・`--git-dir`・`--work-tree`・`--no-pager`・`--no-verify` を `PowerShell(...)` の形で。ask：`PowerShell(git push*)`。上の運用の決まり（push は Bash の道具でだけ）も残す。
   - **すき間の禁止も足した**（SEC-181・RVF-062。同日）。Bash 側の deny：`git push -d*`・`git push --prune*`・`git push * --prune*`・`git push --follow-tags*`・`git push * --follow-tags*`・`git push * :v*`・`git -c * push*`・`git --git-dir* push*`・`git --work-tree* push*`・`git --no-pager push*`・`git push * --no-verify*`。ask：`git config *remote.*`・`*push.*`・`*alias.*`（Bash と PowerShell の両方）、`Edit(./.git/**)`・`Write(./.git/**)`。3 章の `git push --no-follow-tags -u origin main` は、これらの禁止に当たらない（PMO が型を確かめた）。
   - **pre-push フックは、初回の push の後に検討する**（上の「任意」の項目。今は入れない）。
   - **deny に 3 行を足した**（SEC-186。同日。PMO が設定済み）：`Bash(git push --no-verify*)`・`PowerShell(git push --no-verify*)`・`PowerShell(git push --follow-tags*)`。`git remote *` の ask は足していない。**初回の push の後に、pre-push フックと一緒に検討する**。
   - **`.claude/settings.json` の deny に、次の 9 行を足した**（発注者の決定。2026-11-29。SEC-171。PMO が設定済み）：`git push --mirror*`・`git push * --mirror*`・`git push --tags*`・`git push * --tags*`・`git push --all*`・`git push * --all*`・`git push * :main*`・`git push * :refs/*`・`git -C * push*`。これで、ミラー送信・タグ・全ブランチの送信・main やタグの削除・作業ディレクトリを変えた push が、承認の画面に出る前に拒否される。
2. **取り込みの手続き**
   - PR の必須のチェックがすべて緑になったことを、発注者が画面で確かめてからマージする。
   - PR の番号と SHA を `docs/status.md`・commit-log に記録する。共同作業者は招待しない。
3. **後から気づく**
   - push のたびに `git ls-remote origin refs/heads/main` と手元の SHA の一致を確かめて記録する。
   - 週に 1 回、Activity の画面（強制 push・削除）を確かめる。
   - `F:\ClaudeCode_Archive` の bundle を照合の正本に使う。
4. **秘密と CD**
   - 保護の無い間は、リポジトリの Secrets・AWS の OIDC のロールを置かない。
   - **environment の承認者（stg・本番。環境構成.md 6章 0）は、非公開では Enterprise が要る見込み（要確認。SEC-170）。** AWS 側の CD を作る前に、発注者が公式の説明と画面で確かめる。Enterprise が要るなら、(i) 本番の CD を手元から流す、(ii) OIDC の信頼条件を絞る、(iii) 外の承認の仕組みを使う、のどれかを **ADR で決めてから**、CD を作る。それまで CD は作らない。

その他：

- 強制 push・履歴の書き換えは、運営規程で禁止済み（PMO が行わない）。
- 保護が必要なら、プランを上げる（有料。判断は発注者）か、組織のリポジトリにする。ただし上の 4 のとおり、プランを上げても承認者の設定は足りない可能性がある。

### 2.3 Actions の権限（Settings → Actions → General）

| 項目 | 設定 |
|------|------|
| Actions permissions | **Allow OWNER, and select non-OWNER, actions and reusable workflows**（`OWNER` は自分のアカウント名の表示）にし、許可は GitHub 作成の Actions（「Allow actions created by GitHub」のチェック）と、`pnpm/action-setup@*` だけ。または Allow all actions and reusable workflows のまま（SHA 固定で代替。発注者の判断。6 章） |
| コミット SHA の固定の強制 | **Require actions to be pinned to a full-length commit SHA** の欄があれば**オン**（workflow は既に SHA で固定済み。SEC-174） |
| Workflow permissions | **Read repository contents and packages permissions**（既定を読み取りのみ）。**「Allow GitHub Actions to create and approve pull requests」はオフ** |
| Fork pull request workflows | 非公開リポジトリの欄の書き方で設定する：**「Run workflows from fork pull requests」はオフのまま**（オンにすると、その下に「Send write tokens to workflows from fork pull requests」「Send secrets and variables to workflows from fork pull requests」が出る。**どちらもオンにしない**）。欄が見えない画面では、Fork からの実行は既定で無効。「Require approval for all outside collaborators」の欄があれば、それを選ぶ（外部の共同作業者がいないため） |
| Artifact and log retention | 既定（90 日）か、短く（例：14 日）。ログに秘密は出さない作りだが、保管は短いほうが安全 |

workflow 側も、既に `permissions: contents: read` を最上位に置き、ジョブごとに足していない（最小）。

### 2.4 Dependabot・コードセキュリティ（Settings → Code security）

- **Dependency graph**：**オン**（Dependabot alerts の前提。非公開では既定でオフのことがある。SEC-169）。
- **Dependabot alerts**：オン。**Dependabot security updates**：オン。
- **Dependabot version updates**：`.github/dependabot.yml`（npm・github-actions・docker を毎週）が、push 後に自動で有効になる。提案の Pull Request は**自動でマージしない**。
- **Secret scanning**・**Push protection**：非公開リポジトリでは利用できない場合がある（Advanced Security の契約が要る）。画面に出ていればオン。出ていなければ、1 章の手元の検査が代わり。
- **Private vulnerability reporting**：任意。

### 2.5 料金の上限（Settings → Billing and plans。アカウント側）

- **Budgets and alerts** で、GitHub Actions の予算を **0 USD、「Stop usage when budget limit is reached」をオン**にする（無料の枠を超えたら止まり、課金されない）。
- 「込みの利用額」の残りは、Billing の Usage 画面で見る。

### 2.6 使わない機能を止める（Settings → General → Features）

- **Wiki**・**Projects**・**Discussions** は使わないのでオフ（書き込み先・公開面を増やさない。**Issues** は使うなら残す。SEC-169）。

### 2.7 招待・環境（今は設定しない）

- 共同作業者は今は招待しない。
- `stg`・`production`・`production-infra` の environment と CODEOWNERS は、**AWS 側の CD を作る前**に設定する（環境構成.md 6章 0）。**承認者の設定にプランの条件がある**（2.2 の 4。ADR で決める）。S0 では不要。

## 3. リモートの追加と push（[PMO]。発注者の明示の承認のあとにだけ実行。Git Bash）

承認の前提：1 章の検査が合格し、2.1 が終わって URL が分かっていて、**6 章の決定 1・2（メールの切り替え・fine-grained PAT の保存）が実施済み**。**push しない状態で、次の内容を発注者に見せてから承認を得る**：送る先の URL、送るブランチ（`main`）、コミット数、**1 章で検査した HEAD の SHA**、1 章の結果。

**前の順（SEC-182）**。検査のあとにコミットを増やさないため、次の順で行う。

1. `git config user.email` が発注者の指定のアドレスであることを確かめる（6 章の決定 1。このリポジトリだけ。2026-11-29 に設定済み）。
2. 送るものを**すべてコミット**する（切り替えのあとのコミットなので、新しいコミットは指定のアドレスになる）。
3. **最後の HEAD で 1 章を流す**。970ecfd は検査済み（6 章 8）なので、`970ecfd..HEAD` の範囲だけを検査してもよい（1 章 3 の `git log` に範囲を付ける）。
4. **その SHA（1 章 9）を、発注者への承認の材料にする**。

3 を流したときの記録に、次の 3 点を書く（コードレビューの勧め）。

   1. エラーの出力に `fatal`・`error` がないこと。
   2. マージがあれば、3 の出力にマージのコミットのハッシュが含まれうること。
   3. 日本語のファイル名がそのまま出ること。


```bash
git status --short                         # 未コミットの変更を、先にコミットするか除外する
git branch --show-current                  # main であること
git rev-parse HEAD                         # ★1 章 9 で検査した SHA と同じであること。違えば push せず、1 章をやり直す（SEC-167）
git remote add origin https://github.com/<OWNER>/<REPO>.git
git remote -v
git push --no-follow-tags -u origin main   # 強制 push（--force）は使わない。タグは送らない（SEC-178）
```

- **push の直前の SHA の一致確認は必須。** 承認の時点の SHA と違うものを送らない。
- 認証は、6 章の決定 2（fine-grained PAT を Git Credential Manager に保存）のとおり、発注者の端末で行う。トークンを端末の履歴・コマンドラインに書かない。PAT の権限は、このリポジトリだけの **Contents: Read and write** と **Workflows: Read and write**（`.github/workflows/` を含む push に要る。Metadata: Read は自動で付く）。
  - (a) 初回の push の前に、発注者が、GCM に github.com の**古い OAuth の資格情報が残っていない**ことを確かめる（Windows の「資格情報マネージャー」で github.com を見る。あれば削除。OAuth のトークンは、PAT より広い権限を持つことがある。SEC-180）。
  - (b) 認証の画面（GCM の選択）では **「Token」** を選ぶ（ブラウザでの OAuth のログインを選ばない）。
  - (c) 拒否されたら、**OAuth で送り直さず**、5 章の手順で止まる（PAT の権限・期限・リポジトリの指定を発注者が確かめる）。
- **タグは今は push しない**（`--tags`・`--all` は使わない。`--no-follow-tags` で、注釈つきタグが自動で付いて行くことも防ぐ）。必要なタグは別に承認を得る。
- push の直後、`git ls-remote origin refs/heads/main` が手元の SHA と一致することを確かめて、控える。

## 4. 初回の CI の確かめ方

push で `ci.yml`（`on: push: branches: [main]`）が自動で動く。`infra.yml` は `infra/**`・`docker/**` を含む変更なので動く。`base-image-check.yml` は毎週と手動のため、初回は手動で 1 回流す。

1. GitHub の **Actions** タブで、`CI`・`Infra` の実行を開く（URL を控える）。
2. **ジョブの一覧と、合格の条件**（S0 の ①②③）：

| 確認 | 見る場所 | 合格 |
|------|---------|------|
| ① CI が通る | `CI` の `lint・型検査・単体試験・ビルド`、`DB`、`画面の CSP 確認`。`Infra` の `CDK` | すべて緑 |
| 構文の確認（ST-01） | `lint・型検査…` ジョブの「verify-image.sh の APP_CHECK の構文確認」 | 「APP_CHECK の構文：合格」 |
| ② arm64 | `コンテナイメージのビルドと検査（arm64…）`。手順「アーキテクチャの確認」「イメージの検査（docker/verify-image.sh）」「通過の記録」 | すべて緑。要約に `uname -m: aarch64`、イベント、コミットの SHA |
| ③ 省略 8 件（ST-02） | `lint・型検査…` ジョブの「省略 8 件の Linux での実行」、ジョブの要約（見出し「省略 8 件の Linux での実行（ST-02）」） | `- 合格 …skip-web.json：…省略 0` と `- 合格 …skip-infra.json：…省略 0`（行頭は `- `） |

   - 要約のコミットの SHA は、push のときは push した SHA、**PR のときは PR の先頭（`pull_request.head.sha`）**。イベント名（`push`／`pull_request`）も一緒に出る。1 章 9 の SHA と照らす。
   - ③ の手順は `shell: bash`（`-eo pipefail`）で動かしている。省略・失敗が 1 件でもあれば script が 1 で終わり、手順が赤くなる（形が違う JSON は 2）。

3. arm64 のジョブが **Queued のまま始まらない**場合：ランナーが使えない。環境構成.md 11.2 (u) の代替（(1) プランの変更、(2) 自己ホスト、(3) stg の実機で確認）から発注者が選ぶ。
4. 通過の記録：Actions の実行の URL・コミットの SHA・各ジョブの結果を、テスト結果報告書（7b）と環境構成.md 11.2 (u) の記録に残す（**この記録がないと stg に最初のデプロイをしない**）。
5. `base-image-check`：Actions → `base-image-check` → **Run workflow**。緑（一致）であること。赤（古い）の場合は環境構成.md 3章の手順で上げる。
6. 失敗の見方：赤いジョブを開き、最初に赤くなった手順のログを見る。リトライで通るもの（ネットワーク起因：`pnpm install`・`pnpm audit`・Docker Hub の取得）と、直すものを分ける。直す場合は不具合票（debugger）へ。
   - **注記（Node 20 の非推奨）**：実行のページの Annotations に「Node.js 20 actions are deprecated」といった警告が出ることがある。**これは失敗ではない**（ジョブは緑のまま）。無視してよいが、記録には残す。
   - **直すとき**：workflow を手で書き換えない。Dependabot（github-actions）が出す、新しい版への Pull Request を確かめて取り込む。確かめることは、(a) 提案の SHA が、その Action の公式リポジトリのリリースのタグの SHA と一致すること、(b) 新しい版が Node 24 以降で動く旨がリリースの説明にあること、(c) 取り込み後に CI が緑になること。
7. Dependabot：数時間以内に Pull Request が出ることがある。**自動ではマージしない**。
8. 利用額：Billing の Usage で、1 回の CI（全ジョブ）の分数と金額を見る。目安は 1 回 約 30〜40 分（約 0.2 USD）。月の 12 USD の枠なら、約 50〜60 回の実行分。超えそうなら、頻度（push の回数）を減らす。
9. **所要時間と timeout**：`lint・型検査・単体試験・ビルド` ジョブの `timeout-minutes` は **30 分に上げてある**（PMO の判断。RVF-044）。非公開リポジトリの `ubuntu-latest` は **2 vCPU** のため、公開の 4 vCPU より遅い見込み。**初回の実測（ジョブの所要時間）を見て、余裕が十分あれば 15〜20 分に戻す**（実測の 2 倍程度を目安）。実測を記録に残す。
10. **Actions の SHA 固定の照合（SEC-174・RVF-053）**：コードレビューで、次の 3 つが公式のリリースのタグの SHA と**一致することを確認済み**。

| Action | 版 | SHA（先頭） | 結果 |
|--------|----|------------|------|
| actions/checkout | v7.0.1 | 3d3c42e5… | 一致（2026-12-07 に GitHub API で照合。旧：v4.4.0 11d5960a…） |
| actions/setup-node | v7.2.0 | 8fccf151… | 一致（同上。旧：v4.4.0 49933ea5…） |
| pnpm/action-setup | v6.1.1 | 73e46992… | 一致（同上。注釈つきタグの指すコミット。旧：v4.4.0 fc06bc12…） |

    - 初回の push の後、Dependabot の提案が出たとき、同じ方法で照合を続ける。2.3 の「Require actions to be pinned to a full-length commit SHA」がオンにできれば、オンにする。

## 5. 失敗したときの戻し方

どれも**破壊的な操作（`git push --force`・履歴の書き換え）は、発注者の明示の承認なしにしない**。

| 状況 | 戻し方 |
|------|-------|
| 1 章の検査で秘密が見つかった | リポジトリを作らない／作っていても push しない。値は**失効（ローテーション）が先**。そのうえで、履歴から取り除く方法（`git filter-repo` 等）を発注者と決める。この間は push しない |
| push が拒否された（認証・保護ルール・メールの保護） | `git remote -v` と URL を確認。保護ルールなら 2.2 の順（初回のあとで有効化）。メールの保護（`GH007`）なら 6 章の決定 1 を確かめる（「Block command line pushes…」がオフか）。認証なら発注者の端末でログインし直す。**強制 push はしない** |
| URL を間違えて remote を追加した | push 前なら `git remote set-url origin <正しい URL>`、または `git remote remove origin`（ローカルの設定だけ。履歴は消えない） |
| 間違ったリポジトリへ push した | 発注者が、そのリポジトリの Settings → Danger Zone で削除か、Private のままにして削除を判断する（**削除は発注者が行う**）。入れた秘密があれば失効させる |
| 秘密を push してしまった | **すぐ失効**（キー・トークンを無効にして再発行）。Private でも履歴に残るため、リポジトリごと削除して作り直す方法が最も確実（発注者の判断）。作り直す場合は 1 章からやり直す |
| CI が赤い（自分の変更の不具合） | 原因を直す新しいコミットで対応する（`git revert <SHA>` の新しいコミットを推奨。履歴を書き換えない）。`main` が赤いままの間は、ほかの変更を入れない |
| CI の workflow 自体が誤っている | 該当の workflow を直す PR か、直前の版へ戻す `git revert`。一時的に止めるなら、Actions → 該当の workflow → ⋯ → **Disable workflow**（ファイルは消えない。再開は Enable） |
| arm64 のランナーが使えない／枠を超えた | 4 章の手順 3（代替）。無料の枠を使い切ったら、予算の上限（2.5）で止まる。翌月の初めに戻る。急ぐ場合は発注者が予算を上げるか判断する |
| 全部やり直したい | リポジトリを発注者が削除し、手元は `git remote remove origin`（履歴はそのまま残る）。2.1 から作り直す |

## 6. 発注者の決定事項（2026-11-29 に決定済み。push の承認の前に、実施の状況を確かめる）

下の 1〜3 は発注者が決めた。実施の状況は `docs/status.md` に記録する（秘密・メールの値は書かない）。**4・5・7・8 も決定済み**。6 は CD の前に決める（S0 では不要）。

| # | 項目（指摘） | 決定の内容 |
|---|-------------|-----------|
| 1 | **メールアドレス（SEC-168）：(A) 受け入れる** | ・**既存のコミットは書き換えない**。<br>・**2026-11-29 の発注者の指示で、noreply には切り替えず、これまでどおり会社のドメインのアドレスを使う**（このリポジトリだけ `git config --local`。値はこの文書に書かない。19ee512 の 1 件だけ、一時的に設定した別のアドレスで記録されている）。当初の案は、このリポジトリだけ `git config user.email "<noreply アドレス>"` に切り替える（`--global` は付けない。新しいコミットから有効。確認は `git config user.email`）。noreply アドレスは、GitHub の Settings → Emails の **Keep my email addresses private** を**オン**にしたときに表示される `<ID>+<ユーザー名>@users.noreply.github.com`。<br>・**条件**：共有・公開・移管・bundle や zip の共有の前に、`git filter-repo --mailmap` で履歴を書き換える（破壊的。発注者の承認と、書き換え前の bundle の保管〔`F:\ClaudeCode_Archive`。D: は使わない〕が要る）。この条件を status.md に記録する。`.mailmap` を置くだけでは、オブジェクトにアドレスが残るので対策にならない。<br>・**「Block command line pushes that expose my email」はオフのまま**にする（オンだと、既存のコミットのアドレスが理由で初回の push が `GH007` で拒否される）。(B) で書き換えたあとにオンにする。<br>・1 章 5 の (c) に出るファイル（絶対パスを含む追跡中の 3 ファイル）も、この条件のときに一緒に直す |
| 2 | **資格情報（SEC-175）** | **このリポジトリだけの fine-grained PAT**（Repository access は Only select repositories でこのリポジトリのみ、Permissions は **Contents: Read and write** と **Workflows: Read and write** だけ〔Metadata: Read は自動で付く。ほかは付けない〕、**期限は短く**〔例：30 日〕）を、**発注者が自分で作り**、Git Credential Manager に保存する。**PMO には渡さない**。トークンをコマンドライン・ファイル・チャットに書かない。期限が切れたら作り直す。GCM に古い OAuth の資格情報が残っていないことの確認・認証の画面で「Token」を選ぶこと・拒否されたら OAuth で送り直さず 5 章で止まること（3 章。SEC-180） |
| 3 | **deny の追加（SEC-171）：追加済み** | 2.2 の 1 に書いた行（SEC-171・179・181・186）を設定済み（PMO が設定。本書の作成者は設定を変えていない） |
| 4 | **Actions の許可（2.3）** | (a) Allow OWNER, and select non-OWNER, actions and reusable workflows（許可を絞る）／(b) Allow all（SHA 固定で代替）。**決定：(a) 絞る**（2026-11-29、発注者）。GitHub 作成の Actions と `pnpm/action-setup` だけを許可する |
| 5 | **保護ルールとプラン（2.2）** | (a) Free のまま、代わりの統制（3 層）で運用／(b) プランを上げる（有料。environment の承認者は、どちらでも Enterprise が要る見込み。SEC-170）。**決定：(a) Free のまま、代わりの統制で運用する**（2026-11-29、発注者） |
| 6 | **environment の承認者（SEC-170）** | CD の前に、公式の説明と画面で確かめ、結論を **ADR** にする（手元から流す／OIDC の信頼条件を絞る／外の承認の仕組み）。S0 では決めなくてよい。[ ] CD の前に決める |
| 7 | **秘密の検査の道具（SEC-166 (4)）** | 1 章の手元の検査に加えて、gitleaks か trufflehog を使うか（導入は承認が要る）。**決定：いまは使わない**（2026-11-29、発注者）。7b の後半で改めて判断する |
| 8 | **1 章 2・3・5 の「全履歴を読む検査」の実行（SEC-166）** | `git log --all` 系は、発注者の承認が要る操作。**決定：発注者が全履歴の検査を了承した**（2026-11-29）。<br>**記録（SEC-183）**：PMO が、値を出さない node の script で、HEAD 970ecfd を検査した。結果は次のとおり。<br>・鍵・AWS のキー・GitHub と npm のトークン・Slack・JWT：**0 件**。<br>・DB の URL：すべて localhost か例示のもの。<br>・`KEY=値` の形：試験の値と名前だけ。<br>・.gitignore の対象が履歴に入ったことは **0 件**。<br>・作者のメール：**1 つ（会社のドメイン）**（6 章の決定 1 で受け入れ済み）。<br>970ecfd より後のコミットは、3 章の前の順（SEC-182）で、最後の HEAD を検査する |

## 7. 変更履歴

| 版 | 日付 | 内容 |
|----|------|------|
| v0.1 | 2026-11-29 | 初版（devops-engineer）。7b S0（ST-01）の準備として作成。実行はしていない |
| v0.2 | 2026-11-29 | コードレビュー（RVF-041〜050・052）とセキュリティ監査（SEC-165〜176・178）の指摘を反映。1 章の検査を、値を出さない形に書き直し（出力が空なら合格）。HEAD の SHA の控えと照合、メール・資格情報・Actions の許可などの「発注者の決定事項・選択の欄」（6 章。メール＝(A)・fine-grained PAT・deny 追加済みを記録）、Actions の SHA の照合結果、timeout の 30 分、Node 20 の非推奨の注記を追加。パスを相対の書き方に。push を `--no-follow-tags` に |
| v0.3 | 2026-11-29 | 再レビュー（RVF-055〜062）と再確認（SEC-179〜185）の指摘を反映。1 章 3 の awk を、見出しと本文を状態で分ける形に直し（RVF-056）、JSON の名前の形（RVF-055）・PGP と Bearer（RVF-061）・マージ（`--diff-merges=first-parent`。RVF-058）・`core.quotePath=false`（RVF-060）を追加。2 (b) に `grep -v '^$'` と「`fatal` は不合格」（RVF-057）。伏せ字の `sed`（RVF-059）。PAT の権限に Workflows を追加し、GCM・Token・拒否時の扱い（SEC-180）。2.2 に PowerShell の道具で git の書き込みをしない運用（SEC-179。deny は設定済み）。3 章に前の順（SEC-182）。6 章 5・8 の決定と全履歴の検査の記録（SEC-183）。24 行・`F:\ClaudeCode_Archive` の誤りを修正（SEC-184）。ci.yml・script・settings.json は変えていない |
| v0.3 追記 | 2026-11-29 | 小さな指摘を反映。1 章 2 の名前の検査に `--diff-merges=first-parent`（RVF-063）。伏せ字の `sed` に、`:`・`=` の無い行の分を追加（RVF-064）。24 行の合格の条件・6 章 3（SEC-188）。2.2 に deny の 3 行（SEC-186）。`git remote *` の ask は初回の push の後に pre-push フックと検討。3 章の前の順に記録の 3 点（SEC-182）。ci.yml・script・settings.json は変えていない |
