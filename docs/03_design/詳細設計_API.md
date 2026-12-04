# 詳細設計書（API）：Web版工程管理システム

> 保存先：`docs/03_design/詳細設計_API.md`（データは `詳細設計_データ.md`、画面は `詳細設計_画面.md`）
> OpenAPI（`openapi.yaml`）は ADR-009 に従い、共有パッケージの zod 定義から **自動生成** する。本書は zod の定義を作るための仕様で、手書きの別ファイルは置かない。生成物は CI で本書の一覧（3章）と食い違わないことを検査する。
> **v0.22（2026-12-04。発注者の決定）：** 自動生成の仕組みはまだないため、予備診断（ST-03）で ZAP に読み込ませる用途で、`docs/03_design/openapi.yaml`（OpenAPI 3.1。全66本＋`/healthz`）を **手で作った**。**正は本書と実装（`apps/api/src/routes/`・`packages/shared/src/`）で、OpenAPI は診断と参照の用途**。食い違いを見つけたら、本書と実装を正として `openapi.yaml` を直す（自動生成を実装したら、手書きの版は置き換える）。

| 版 | 日付 | 作成 | 状態 |
|----|------|------|------|
| 0.1 | 2026-11-14 | data-api-designer | ドラフト（設計承認待ち。DES-064 CSV インジェクション対策は security-auditor の確認待ち） |
| 0.2 | 2026-11-14 | system-architect（設計リーダー） | `設計整合性チェック.md` を反映：制限状態のセッション15分（D-02）、`Session.idleExpiresAt` と `/sync` の `sessionIdleExpiresAt`（D-03）、`projectId` の繰り返し指定（D-06）、ダッシュボードの `projectId`・`mine`・`overdueCount`（D-07・D-08）、`GET /projects` の件数・進捗率（D-09）、CSV エラーの `value`・`hint`（D-13）、7章・8章の採否。エンドポイント数は63本のまま |
| 0.3 | 2026-11-14 | system-architect（設計リーダー） | 設計セキュリティ確認（`docs/05_review/レビュー記録_設計セキュリティ.md`）を反映：第二要素の登録コード（SEC-001。#6・#10・#12・#16）、他の管理者への通知（ダッシュボードの `securityEvents`）、重要な管理操作の再認証（SEC-007。**#64 `POST /auth/reauth` を追加し64本**、`403 REAUTH_REQUIRED`）、`503 SERVICE_BUSY`・`409 IMPORT_IN_PROGRESS`（SEC-002）、CSV の危険文字の集合の拡張（SEC-008）、制作で対応する指摘の注記（SEC-003〜006・014〜015・017・019・021・022） |
| 0.4 | 2026-11-14 | system-architect（設計リーダー） | クラウドを AWS に変更（発注者の指示。ADR-001）：接続元 IP は ALB が付ける `X-Forwarded-For`、`/healthz` は ALB のターゲットグループの正常性確認、ログは CloudWatch Logs、管理者への通知は CloudWatch のアラーム → SNS、ブルー/グリーンのデプロイに合わせた互換の記述。**API の本数・仕様・エラーコードは変更なし（64本）** |
| 0.5 | 2026-11-15 | system-architect（設計リーダー） | インクリメント0のコードレビュー（`docs/05_review/レビュー記録_インクリメント0_コード.md`）の設計への確認を反映（承認済みの設計の範囲内の明確化）：実績日時の検査と範囲（2.1。RV0-004、データ編 J-8）、タブの復帰・画面の焦点の戻りは「操作」に数えず `GET /auth/session` を呼ばない（2.1・#3。RV0-013）、開発時の API のポート（2.1）、CSV の1行の列の改行の拒否（5.3。RV0-007、データ編 J-10）。**API の本数・HTTP のエラーコード（`code`）は変更なし（64本）**。CSV の行のエラー（5.4）に `TEXT_INVALID_CHAR` を追加（制御文字の検査の違反のコードが未定義だったため。互換のある追加） |
| 0.6 | 2026-11-15 | system-architect（設計リーダー） | インクリメント1のレビュー（`docs/05_review/レビュー記録_インクリメント1_コード.md` 3.2・`_セキュリティ.md`）と実装メモ 5.4 を反映（承認済みの設計の範囲内の明確化）：段階の移行で絶対期限を引き継ぐ（2.1・2.7。B-20②）、ログイン系の回数制限に `/auth/reauth`（2.1。B-23）、回数制限の種別・保守モード・`no-store` は照合したルートで決める（2.1。SEC-052）、セッションごとの回数制限（2.1。SEC-053④）、ロックの判定の競合対策と管理者の失敗回数（4.1 の「ロックと失敗の数え方」・#1 ④。SEC-053・B-17）、降格でも第二要素を消す（#12。B-18）、書き込みの中で実行者を確かめ直す（4.2。RV1-007）、セッションのある要求の `ACCOUNT_LOCKED`・`INITIAL_PASSWORD_EXPIRED` はセッションの終了として扱う（2.6・4.2。RV1-005）。**API の本数・HTTP のエラーコード（`code`）は変更なし（64本）**。管理者の無効化・再有効化の再認証（SEC-056）は発注者の判断待ち（8章・`設計整合性チェック.md` C-26） |
| 0.7 | 2026-11-15 | system-architect（設計リーダー） | PMO の決定（発注者が「他の判断は任せます」と一任したため、発注者に代わって決定。2026-11-15）を反映（`設計整合性チェック.md` 13章）：**C-26・SEC-056 は案 B**＝対象が管理者のとき、#13（無効化）・#14（再有効化）は再認証（#64）が必須で、`security.admin_event`（`admin_deactivated`・`admin_reactivated`）を記録（2.6・2.8・#64・4.2・`securityEvents` の `kind`・8章）。**C-09・Q-06**：漏えい照会は stg・本番から許可、本番は `PWNED_PASSWORDS_ENABLED` の明示と `https:` の URL が必須（#4）。よく使われるパスワードの一覧は約10万件（SecLists 案、要確認。#4）。C-27 は ADR-011 の案 A（A-7）。**API の本数（64本）・HTTP のエラーコード（`code`）は変更なし**。`security.admin_event` の `detail.event` と `securityEvents[].kind` の値が2つ増える（互換のある追加） |
| 0.8 | 2026-11-15 | system-architect（設計リーダー） | インクリメント2の実装メモ 5.6（B-36〜B-51）・5.1（W2-1〜W2-16）とセキュリティのレビュー §9（SEC-066）を反映（`設計整合性チェック.md` 14章）。**PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-15）**：①お知らせの「削除」は表示の終了（`PATCH` で `displayUntil` を現在に）で行い、`DELETE` の API は設けない。API の操作では物理削除しない（4.7。B-47・W2-5）。②#28 の各工程に `taskCount`（削除されていない所属タスクの件数）を加える（4.3。W2-4。実装は後のラウンド）。③#26 の無効・匿名化済みの利用者は 400 `VALIDATION_FAILED`（`USER_INACTIVE`）のまま。2.6 の `USER_ANONYMIZED` から「メンバー追加」を外した（B-39）。明確化：利用者ごとの制限はタスクごと・上限は DB の確保が保証（2.1。SEC-066）、判定の順序（2.8。B-38）、変更なしの PATCH・削除済みへの操作・クエリの検査・並べ替え（2.1・2.6。B-41〜B-44）、お知らせの並び・日時・警告（4.7。B-46）、設定の削除の検査の順・件数の拡張メンバー（2.6・4.7。B-48）、権限表の範囲・実行者の読み直し（2.8。B-36・B-50）、メンバー一覧の範囲（4.3。B-40）。**API の本数（64本）・HTTP のエラーコード（`code`）は変更なし**。`taskCount` は応答へのキーの追加（互換あり） |
| 0.9 | 2026-11-15 | system-architect（設計リーダー） | インクリメント2のレビュー（`docs/05_review/レビュー記録_インクリメント2_コード.md`・`_セキュリティ.md`）に対する **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-15）** を反映（`設計整合性チェック.md` 15章）。①**RV2-002：状態・区分の一括保存の API を追加**（**#65 `PUT /settings/statuses`・#66 `PUT /settings/categories`**。管理者のみ。全件を表示順に送り、1トランザクションで全部か0件を反映。送らなかった行は論理削除。4.7）。**API は64本→66本**。単体の #45〜#52 は残す。②**SEC-071**：#56 に `endNow: true`（サーバーの時刻で表示を終える。予約は開始も現在の1秒前にする）、お知らせの登録・編集の監査に本文を残す（4.7）。③**SEC-069**：受け付けない文字（双方向の制御文字・ゼロ幅の文字・U+2028/2029）を 2.6.1・5.3・5.4 に追加。④**SEC-074**：#22 の監査 `project.update`（4.3）。⑤**SEC-076**：区分・工程の数に上限を設けないこと（並べ替え・一括保存の 1,000 件だけ）を明記（2.1・4.3・4.7）。⑥**RV2-005(c)**：#1〜#18・#64 の権限表への移行はインクリメント3（2.8）。権限表の説明（2.8）と本数（3章）を更新。HTTP のエラーコード（`code`）は増えない（既存のコードを使う）。入力の検査の厳格化（③）は最初のリリースの前のため、2.4 の「破壊的な変更」には当たらない |
| 0.10 | 2026-11-15 | system-architect（設計リーダー） | v0.9 で残した要判断（`設計整合性チェック.md` 15.4）への **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-15）** を反映（同 15.5）：①#65・#66 の要求に **`baseCursor`（必須）**。要求にない有効な行が `baseCursor` より後に作られた・変更されていれば 409（4.7）。番号は #65＝状態・#66＝区分で確定。②メモの受け付けない文字は複数行の集合（CSV のメモの列も。5.3）。③終了済みのお知らせへの `endNow` は変更なしの 200（4.7）。④予約の判定 `displayFrom >= now` を確認。API の本数（66本）・エラーコードは変わらない |
| 0.11 | 2026-11-15 | system-architect（設計リーダー） | RV2-017（`docs/05_review/レビュー記録_インクリメント2_コード.md` 9.5）への **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-15）** を反映（`設計整合性チェック.md` 16章）：(a) #65・#66 の監査は **1件の `settings.status.replace`／`settings.category.replace`**（追加・削除・前後の変更・反映後の並びをすべて `detail` に入れる。行ごとの `.create`・`.update`・`.delete`・`.reorder` を置き換える。4.7・9章-8）。(b) 一括保存の `STATUS_IN_USE`・`CATEGORY_IN_USE` は **合計の件数＋`inUse[]`**（使用中の行と件数の一覧。2.6・4.7）。(c) #65 の各行の **`isDone` は必須**（省略は 400 `REQUIRED`。4.7）。API の本数（66本）・HTTP のエラーコード（`code`）は変わらない。問題の詳細に `inUse` のキーが増える（互換のある追加） |
| 0.12 | 2026-11-16 | system-architect（設計リーダー） | インクリメント3のレビュー（`docs/05_review/レビュー記録_インクリメント3_コード.md`・`_セキュリティ.md`）と実装メモ 5.7（B-61〜B-70）を反映（`設計整合性チェック.md` 17章）。**PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-16）**：①**RV3-006**：`plannedAssigneeId`・`actualAssigneeId` を **繰り返し可（最大50）・`none`＝未設定** に広げる（未設定か、指定した ID のいずれか）。#33・#41、後の CSV #58 に共通（4.5）。②**RV3-018**：タスクの応答の `project` に `isArchived` を加える（2.2）。③**SEC-081**：#37 の「すでにその位置」は呼び出した人に見える範囲で判定する。④**SEC-084**：担当者の検査はメンバーかを先に確かめ、メンバーでなければ `NOT_A_MEMBER`（4.4）。⑤**SEC-085**：1行の項目の受け付けない文字に U+034F・U+17B4・U+17B5・U+2800 を加え、異体字セレクタは許す（2.6.1。範囲はデータ編 2.12(1)）。⑥**SEC-082 ③**：振り直しはアーカイブ中のプロジェクトのタスクの `sort_key`・変更番号も書き換える（#37）。⑦**SEC-086**：`policyFor` は上書きを受け付けず、返す方針は凍結する（2.8）。明確化：#36・#37 の削除済みのタスクは 409 `deleted: true`（B-63・B-70③）、#37 の前後は隣り合わなくてよい（B-65・B-68・B-70④）、#41 の `statusId`・`sort`・`limit`・`offset` は「無視」でなく 400 `UNKNOWN_FIELD`（4.5。コードレビュー 3.1）。**API の本数（66本）・HTTP のエラーコード（`code`）は変わらない**。①は入力の検査を緩める変更、②は応答へのキーの追加で、どちらも v1 の中で互換がある（2.4） |
| 0.13 | 2026-11-16 | system-architect（設計リーダー） | `設計整合性チェック.md` 17.4 の要判断への **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-16）** を反映（同 17.6）：①#58 は `limit`・`offset` を含む未知のクエリを 400 `UNKNOWN_FIELD`（4.9。#41 と同じ）。②かんばんのカード（#41）の `project` にも `isArchived`（2.2・4.5）。③#36 の動作から `FOR UPDATE` を外す（直列化のロックで足りる。B-64）。④前後を指定しない移動の「すでにその位置」も見える範囲で判定（#37）。担当者の絞り込みの範囲の外・存在しない ID は0件（4.5。v0.12 のとおり確定）。API の本数（66本）・HTTP のエラーコードは変わらない |
| 0.14 | 2026-11-16 | system-architect（設計リーダー） | インクリメント4のレビュー（`docs/05_review/レビュー記録_インクリメント4_コード.md` RV4-001〜019・3.2・3.3、`_セキュリティ.md` SEC-089〜093）と実装メモ 5.8（B-81〜B-87）・5.1（W4-x）への **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-16）** を反映（`設計整合性チェック.md` 18章）：①**RV4-001**：背景の取り直しはヘッダー **`X-Background-Refresh: 1`** を付け、サーバーは **GET でこの印があれば `activity: 'none'`**（`last_activity_at` を更新しない）として扱う。GET 以外では無視する（2.1・4.8）。②**RV4-002**：`/sync` の `since` は `/sync` の応答の `cursor` だけで進める（4.8）。③**RV4-005**：「登録順」は `tasks.seq`（マイグレーション 0007。データ編 2.2.11）。2.3・#33・#42・#43・#58 の並びの記述を `seq` に改めた。④**RV4-007**：#42 の各項目に **`projectIsArchived`**（4.5）。⑤**B-83・3.2**：お知らせの表示期間の切り替わりは `/sync` で伝えない。画面の取り直しの規則と、将来の任意の改善 `noticesNextChangeAt`（採らない）を 4.8 に記録。⑥**B-82・B-85・B-86**：`members.mine` は管理者では常に `false`（4.8）、ガントの `processes` はタスクのあるプロジェクトだけ（#42）、ダッシュボードの `mine=true` でも0件のプロジェクトを出す・`securityEvents` は自分が対象の事象も含む・アーカイブ中の `projectId` は 404 でなく空（#43）。⑦本番は `BUILD_ID` が必須（2.4・4.8。インクリメント7）。⑧SEC-090 ③（ガントの件数の上限か警告）は **未決**（stg の前の性能確認の後に決める。#42）。**API の本数（66本）・HTTP のエラーコード（`code`）は変わらない**。`projectIsArchived` は応答へのキーの追加、ヘッダーは任意の要求ヘッダーで、どちらも v1 の中で互換がある（2.4） |
| 0.15 | 2026-11-16 | system-architect（設計リーダー） | `設計整合性チェック.md` 18.4 の要判断への **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-16）** を反映（同 18.5）：①#42 の各項目に **`seq`**（登録順。画面の「日付未設定」欄の並びに使う。2.3・4.5）。②管理者が伏せ字にした変更履歴の値は、#39・#40 の `oldValue`・`newValue` に **「（管理者が伏せ字にしました）」** が入る（4.6。伏せ字の DB の関数はインクリメント7。データ編 2.10）。③RV4-015：#42 の並びは v0.14 のまま確定（予定開始日〔空は末尾〕→ 予定終了日 → `seq`）。④SEC-090 ③は stg の前の性能確認まで未決、上限が要るなら発注者がそのとき確認する（#42）。API の本数（66本）・HTTP のエラーコードは変わらない。`seq` はキーの追加で互換あり |
| 0.16 | 2026-11-17 | system-architect（設計リーダー） | インクリメント5のレビュー（`docs/05_review/レビュー記録_インクリメント5_コード.md` RV5-001〜018、`_セキュリティ.md` SEC-097〜103）と実装メモ 5.9（B-93〜B-102）・5.1（W5-1〜W5-17）への **PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-17）** を反映（`設計整合性チェック.md` 19章）：①**SEC-095（B-93）**：#42 の `seq` を外し、応答の中だけの順位 **`order`**（0始まり）にした（2.3・#42。v0.15 の `seq` を置き換え）。②**#40 の拡張**：クエリ `actorId`、エントリの `entity.isDeleted`、取り込みのエントリの `importTaskCount`（4.6。RV5-002・W5-16）。③**#58**：本文は全件を作ってから1回で返す（B-97。「逐次」を改めた）、利用者ごとに同時1本（2本目は 429 `RATE_LIMITED`。SEC-098 ①）。④**#59〜#63**：文字コードは `TextDecoder`（B-95）、空行は「取り込む列がすべて空」（B-96 ③）、行のエラーは5,000件まで＋problem の拡張 `errorCount`・`errorsTruncated`（B-96 ⑧・RV5-001・RV5-008）、`CSV_TIMEOUT`（B-96 ⑨）と列の数・見出しの上限の **`CSV_TOO_MANY_COLUMNS`**（SEC-097・SEC-100）、#61 の `mappings` は全体の置き換え（B-99）、#62 の応答に **`createdProjects`**（B-100）、確定の同時1本は **タスクをまたぐ専用のロック**（RV5-004）、確定した取り込みも期限（24時間）で削除し削除の後の #60 は 404（SEC-101 ①）、監査 `csv.import.commit` の `detail` は ID と件数だけ（SEC-101 ③）（4.9・4.10・5.3・5.4）。⑤**RV5-003（NFR-021）**：移行の比べ方の規則を **暫定** で 5.2.4(5)・5.5 #3 に書いた（**発注者の確認待ち。C-05 の続き**）。**API の本数（66本）は変わらない**。HTTP の `code` は増えない。CSV の行のエラーのコード（5.4）に `CSV_TIMEOUT`・`CSV_TOO_MANY_COLUMNS` を追加（互換のある追加）。`order` への置き換えは最初のリリースの前のため互換の問題にならない（2.4） |
| 0.17 | 2026-11-17 | system-architect（設計リーダー） | インクリメント5の再レビュー（`docs/05_review/レビュー記録_インクリメント5_コード.md` 8章 RV5-017・RV5-023、`_セキュリティ.md` 9章 SEC-104・SEC-105）と実装メモ 5.9（B-103〜B-114）への **PMO の決定（実装を正とする。発注者の一任により、発注者に代わって決定。2026-11-17）** を反映し、設計を実装に合わせた（`設計整合性チェック.md` 19.6）：①**RV5-023**：#58 の 429 は `Retry-After: 1`（4.9）。監査 `csv.import.commit` の `detail` は `importId`・`fileName`・`fileSha256`・`created`・`addedMembers`・`excludedExampleRows`・**`createdProjectIds`（新しく作ったプロジェクトの ID の配列。ID は個人情報ではないので入れる。名前は入れない）**・**`mappedAssignees`（対応付けを指定した一致しない名前の数）**（#62。v0.16 の `mappedCount`・`unsetCount` と「ID の一覧は入れない」を改めた）。`E`・`U` の性質試験は **固定の種の疑似乱数（20,000件）** で `fast-check` は使わない（5.2.4(8)・5.5 #2・9章-6。B-114）。②**SEC-104 ⑤**：#59 の検査は **作業用スレッド（`worker_threads`）** で行い **10秒で強制停止**（`terminate()`）、スレッドのヒープの上限 **256MB**、スレッドの環境変数は **`env: {}`**（秘密を渡さない）、**全体の同時数の上限は設けない**（同じ利用者は同時1本）（4.10 #59・5.3〔DES-066〕）。stg の前の性能確認に「#59（5MB・最悪の入力）を2〜3本同時に送ったときの他の API の p95・メモリの最大値」を加えた（#59・5.5 #10）。③**SEC-105**：#39 では `importTaskCount` は常に `null`（4.6）。④**RV5-017・SEC-100**：状態が空の行は検査の時点の先頭の状態（5.3。v0.16 の追記を確定）、`unknownColumns` の上限（50件・1件100文字）・U+FFFD での置き換え・`unknownColumnCount` を確定の仕様にした（4.10・5.3。「実装と違えば合わせる」の注記を外した）。`CSV_TOO_MANY_COLUMNS`（200列）も確定（5.4）。**API の本数（66本）・HTTP のエラーコード（`code`）は変わらない**。#39 の `importTaskCount` を null にするのは、最初のリリースの前で画面が使っていないため互換の問題にならない（2.4） |
| 0.18 | 2026-11-19 | system-architect（設計リーダー） | **インクリメント6・7 のレビュー（RV6・RV7・SEC-106〜124）への決定** を反映（`設計整合性チェック.md` 20章）。**発注者の決定（2026-11-19）**：①**SEC-107**：#6 の登録コードの照合は **HMAC 方式・SHA-256 方式の両方** に対応（運用 CLI が発行するコードは128ビット以上・鍵を使わない SHA-256。4.1 #6・4.2。データ編 2.2.1）。②**RV6-004・SEC-115**：画面は API のコンテナが同一オリジンで配信（`index.html` は `no-cache`、資産は長期キャッシュ、SPA のフォールバック、全応答にセキュリティヘッダー。2.1「画面の配信」）。**PMO の決定（発注者の一任により、発注者に代わって決定。2026-11-19）**：③**RV7-010**：画面のビルド ID は `__BUILD_ID__` と `index.html` の `<meta name="build-id">`（2.4）。④**SEC-122**：CSP の値と置き場所（`packages/shared` の `CONTENT_SECURITY_POLICY`）、本番の報告だけモードは warn と `securityEvent`（2.1「セキュリティヘッダー」）。⑤**CSV 出力の制限値**（利用者ごと1分5回・同時1本、タスク全体で同時2本、24時間で30回か20万行の警報）を **暫定値** として記載（**発注者の確認待ち**）、429 は理由を区別しない1つの文（4.9 #58・2.6。画面編 7.6.6）。⑥**RV6-011**：管理者に関わる事象のメールは状態の変化ごと（続けて起きるとまとめて1回）を受け入れる（4.2）。**API の本数（66本）・HTTP のエラーコード（`code`）・応答の形は変わらない** |
| 0.19 | 2026-11-20 | system-architect（設計リーダー） | 再レビュー（RV7-014）への追随（`設計整合性チェック.md` 20.8）：#6 の登録コードは **16文字（アプリが発行）または26文字（運用 CLI が発行。表示はハイフン付き）**、長さの定数は `packages/shared`（4.1 #6）。**API の本数・HTTP のエラーコード・応答の形は変わらない** |
| 0.20 | 2026-11-21 | system-architect（設計リーダー） | **発注者の決定（2026-11-21）** を反映（`設計整合性チェック.md` 20.9）：よく使われるパスワードの一覧はアプリに内蔵の921件（4.1 #4 の「設定」。SEC-054・RV7-019）、CSV 出力の制限値は stg で測ってから決める（4.9。暫定値のまま）。**API の本数・HTTP のエラーコード・応答の形は変わらない** |
| 0.21 | 2026-11-29 | data-api-designer | BUG-011 の修正（`docs/06_debug/BUG-011.md`）とコードレビュー（`docs/05_review/レビュー記録_BUG-011_コード.md` RVF-086）を反映：#1 の `loginId` の途中の制御文字は 400 `VALIDATION_FAILED`（`INVALID_FORMAT`。空＝`REQUIRED`、1,024 超＝`TOO_LONG`）。照合・試行の確保・監査ログより前に断り、列挙にならない（4.1 #1）。「ログイン ID は形式を検査しない」方針への例外として明記。**API の本数・HTTP のエラーコード（`code`）は変わらない**。以前は 401 `LOGIN_FAILED`（または NUL で 500）だった入力が 400 になるが、不具合の修正で、画面は決まったコード以外を共通の表示で扱うため v1 の互換に影響しない（2.4） |
| 0.22 | 2026-12-04 | data-api-designer | **発注者の決定（2026-12-04）**：予備診断（ST-03）の前に OpenAPI の定義を作る（`docs/07_test/性能・診断の準備.md` 2.3 の 5。ZAP に読み込ませる用途）。`docs/03_design/openapi.yaml`（OpenAPI 3.1。全66本＋`/healthz`）を手で作り、冒頭に「正は本書と実装。OpenAPI は診断と参照の用途」を明記。実装にあって本書にない `413 PAYLOAD_TOO_LARGE`（JSON 本文が 1MB 超。実装 `errors.ts`・RV0-012）を OpenAPI に載せ、**PMO の判断（2026-12-04）で本書 2.6 のエラーコード一覧にも追記した**。OpenAPI の文法の確認は、ZAP のイメージでの取り込みで行う（ST-03。新しい道具は入れない）。**API の本数（66本）・HTTP のエラーコード・応答の形は変わらない** |

- 入力：基本設計書 v0.1（10章・5.7・14.1）、ADR-003・005・009、要件定義書 v0.5（4.1 権限表・6章・付録A）、`詳細設計_データ.md`（以下「データ編」）。
- 基本設計・ADR の決定に従う。変える必要がある点は **7章「基本設計への変更提案」** にだけ書く（データ編の3章の提案 P-1〜P-9 と通し番号）。
- 画面の設計はしない。画面から必要になる API は、基本設計 5.4 の画面一覧（SCR-01〜16）から推定して用意した。

## 1. 対象範囲と要件対応

| DES-ID | 設計項目 | 対応 REQ / NFR | 種別 | 親の DES |
|--------|---------|---------------|------|---------|
| DES-051 | API の共通仕様（形式・ヘッダー・ページング・バージョニング・破壊的変更） | NFR-010、NFR-001、NFR-002 | API | DES-035 |
| DES-052 | エラー形式とエラーコード体系 | REQ-014、REQ-049、REQ-054、NFR-013 | API | DES-022、DES-035 |
| DES-053 | 認可マトリクスとセッション状態による制限 | REQ-005、REQ-006、REQ-008、REQ-009、REQ-059、NFR-010 | API | DES-006 |
| DES-054 | 認証 API（ログイン・ログアウト・初回パスワード変更・TOTP 登録と確認） | REQ-001、REQ-002、REQ-006、REQ-058、REQ-059、NFR-008、NFR-009、NFR-012 | API | DES-002〜004 |
| DES-055 | ユーザー管理 API（登録・無効化・再設定・初期化・匿名化・名簿） | REQ-003、REQ-004、REQ-060、NFR-020 | API | DES-005、DES-030 |
| DES-056 | プロジェクト・メンバー・工程の API | REQ-007〜009、REQ-013 | API | DES-007、DES-008 |
| DES-057 | タスク API（登録・編集・移動・削除・詳細） | REQ-010〜012、REQ-014、REQ-018、REQ-019、REQ-027〜029、REQ-031、REQ-032、REQ-037、REQ-054、REQ-055 | API | DES-009、DES-019 |
| DES-058 | ビュー API（一覧・かんばん・ガント・ダッシュボード） | REQ-021〜026、REQ-030、REQ-033、REQ-035、REQ-036、REQ-039〜042、NFR-001、NFR-004 | API | DES-011〜015 |
| DES-059 | 設定・お知らせ API（状態・区分・期限間近日数・お知らせ） | REQ-016、REQ-017、REQ-020、REQ-043、NFR-014、NFR-023 | API | DES-010、DES-027 |
| DES-060 | 変更履歴 API | REQ-044〜046 | API | DES-016 |
| DES-061 | 変更確認 API（`/sync`。差分取得のポーリング） | REQ-056 | API | DES-020 |
| DES-062 | CSV 出力 API | REQ-047、REQ-051、NFR-003 | API | DES-017 |
| DES-063 | CSV 取り込み API（検査→確認→確定の3段階） | REQ-048〜052、NFR-003、NFR-021 | API | DES-018 |
| DES-064 | **CSV インジェクション対策** | REQ-051、NFR-021、NFR-011 | API | DES-017、DES-018 |
| DES-066 | CSV の変換規則・エラー文言・往復互換の確認方法（v0.17：検査は作業用スレッドで10秒の強制停止・ヒープ256MB。5.3） | REQ-048、REQ-049、REQ-051、NFR-021 | API | DES-017、DES-018 |

データ側の DES-036〜050・DES-065・DES-067 はデータ編の1章。

## 2. 共通仕様（DES-051・DES-052・DES-053）

### 2.1 基本

| 項目 | 決定 |
|------|------|
| 入口 | `/api/v1/…`（同一オリジン。CORS は使わない）。ほかに認証なしの `GET /healthz`（バージョンなし。基盤の正常性確認用。DB に接続できれば 200 `{"status":"ok"}`、できなければ 503）。クライアントは正常性確認を使わない。v0.4：ALB のターゲットグループの正常性確認に使う（ALB からタスクへ直接届くため、独自ドメインへの転送の対象外。ADR-010）。ALB の 443 のリスナールールは `/healthz` をインターネットに出さず固定の 404 を返す |
| 形式 | リクエスト・レスポンスとも `application/json; charset=utf-8`（CSV の入出力・ファイルのアップロードを除く）。ほかの `Content-Type` は 415 `UNSUPPORTED_MEDIA_TYPE`。応答は gzip／br で圧縮（NFR-001） |
| 名前 | パスは小文字・ハイフン区切りの複数形（`/csv-imports`）。JSON のキーは camelCase。列挙値は小文字（`admin`・`member`・`viewer`）。ID は UUID の文字列。形式が UUID でないパスの ID は 404 |
| 日付・日時 | 日付 `yyyy-mm-dd`。日時は ISO 8601。**出力は日本時間のオフセット付き**（`2026-09-15T09:00:00+09:00`）、入力は任意のオフセットを受け付け、`Z` も可。保存は UTC（DES-034）。実績日時は分未満を拒否。**v0.5（RV0-004）**：日時の各部分を数値として検査し、暦にない日時（`2026-02-30`・`24:00`・`23:60`）・±14:00 を超えるオフセットは繰り上げずに `INVALID_FORMAT`。実績日時の範囲は日本時間で 2000-01-01 00:00〜2099-12-31 23:59（外れたら `OUT_OF_RANGE`。データ編 2.12 (1)・J-8） |
| 工数 | **小数2桁の10進文字列**（`"8.00"`・`"1.50"`）。入力は `^\d{1,3}(\.\d{1,2})?$` の文字列のみ（JSON の数値は受け付けない。浮動小数点の誤差を避ける。ADR-009 の「文字列か数値」の決定）。予実差異も文字列（`"-4.50"`）で、符号の「＋」は付けない |
| 未入力 | `null`。空文字列は未入力として扱わず、`REQUIRED` か `INVALID_FORMAT` にする |
| 更新の意味 | `PATCH` は項目を **省略＝変更なし／`null`＝未入力にする**（JSON Merge Patch 相当。必須項目に `null` は `REQUIRED`） |
| 未知の項目 | リクエストの未知のキーは 400 `VALIDATION_FAILED`（`UNKNOWN_FIELD`）。入力ミスの早期発見のため。レスポンスの未知のキー・未知の列挙値は、クライアントが無視する（2.4） |
| 版番号 | 版管理するリソースの更新（`PATCH`・`PUT`・操作の `POST`）は **ボディに `version`（整数、必須）**。`DELETE` はボディを持たないので **クエリ `?version=`（必須）**。不一致は 409 `VERSION_CONFLICT`。**v0.8（B-43）：`?version=` の欠落・形式の誤り・範囲外は `MALFORMED_REQUEST` でなく 400 `VALIDATION_FAILED`**（`errors[]` の `field` は `version`、`code` は `REQUIRED`・`INVALID_FORMAT`・`OUT_OF_RANGE`。画面が項目つきで扱えるため） |
| 変更なしの更新（v0.8、B-41） | `PATCH` で値が何も変わらない要求（同じ値だけ・`version` だけ）は、**版の照合はしたうえで、版を進めずに現在の内容を返す**（200。変更番号・変更履歴・監査ログも増やさない。A-4 の具体化。ユーザー〔B-25②〕・プロジェクト・工程・状態・区分・期限間近日数・お知らせで共通）。操作の `POST` も、すでにその状態なら同じ扱い：復元（#24）はアーカイブ中でないプロジェクトに 200（変更なし）。ただしアーカイブ（#23）は、アーカイブ済みなら 409 `PROJECT_ARCHIVED`（アーカイブ中への書き込みの共通の規則が先。2.8 の 6） |
| 削除済みへの操作（v0.8、B-42） | 論理削除した工程・状態・区分への `PATCH`・`DELETE`・並べ替えの指定は、404 でなく **409 `VERSION_CONFLICT`（`conflict.deleted = true`、`current = null`）**。画面は競合のダイアログで「削除されたため、操作できません。」を出す（画面編 5.4）。存在しない ID・UUID でない ID は 404。お知らせには削除の操作がない（4.7） |
| クエリの検査（v0.8、B-43） | クエリの真偽値（`moveTasksToNone`・`includeArchived`）は文字列 `true`／`false` だけ（ほかは `INVALID_FORMAT`）。未知のクエリは `UNKNOWN_FIELD`。いずれも 400 `VALIDATION_FAILED`。`limit`・`offset` の範囲は 2.3 |
| 認証 | Cookie `__Host-sid`（HttpOnly・Secure・SameSite=Lax・Path=/）。セッションはサーバー側（DES-037）。ログイン・ログアウト・パスワード変更・第二要素の確認・登録の完了でセッション ID を新しく発行する（固定化の防止）。**v0.6（B-20②）：段階の完了（第二要素の確認・初回のパスワード変更・登録の完了）でセッションを作り直すときは、絶対期限（12時間）を最初のログインのセッションから引き継ぐ**（段階ごとに12時間が延びない）。制限状態の15分は、作り直したセッションの作成時刻から数える（段階ごと。2.7）。`ok` の状態での任意のパスワード変更（#4）も、作り直すセッションは元のセッションの絶対期限を引き継ぐ |
| CSRF | `POST`・`PUT`・`PATCH`・`DELETE` は、ヘッダー `X-CSRF-Token`（ログイン・`GET /auth/session` の応答の `csrfToken`）がセッションのものと一致しなければ 403 `CSRF_TOKEN_INVALID`。**加えて**、`Origin`（なければ `Sec-Fetch-Site`）が同一オリジンであることを検査（多層の防御）。`POST /auth/login` は CSRF トークンを持たない時点のため Origin の検査だけ。方式は security-auditor が妥当と回答。制作で対応：SEC-014（変更系で `Origin` と `Sec-Fetch-Site` の両方がなければ拒否、トークンは定数時間で比較） |
| キャッシュ | `/api/` のすべての応答に `Cache-Control: no-store`（**v0.6、SEC-052：付けるかどうかは生の `req.url` でなく、照合したルート〔下の「ルートによる判定」〕で決める。照合できない要求〔404〕の応答にも付ける**）。応答ヘッダーに `X-Request-Id`（サーバーが生成した UUID。エラー本文の `requestId` と同じ）と `X-Api-Version: 1` |
| 操作に数えない要求 | `GET /sync`、`GET /notices/active`、`GET /healthz` は **無操作60分の判定を延ばさない**（セッションの `last_activity_at` を更新しない。NFR-009、ADR-003）。**v0.14：印 `X-Background-Refresh: 1` のある GET も数えない**（下の「背景の取り直しの印」）。それ以外は操作に数える（更新は60秒に1回まで）。**ログイン期限の予告の［続ける］は `GET /auth/session` を呼んで延長する**（延長専用の API は設けない。v0.2、整合性チェック D-03）。**v0.5（RV0-013）：タブの切り替え・ウィンドウの焦点が戻ることは「操作」に数えない**。画面は焦点の戻りで `GET /auth/session` を呼ばない（取り直しの自動化〔`refetchOnWindowFocus`〕を `GET /auth/session` では使わない）。焦点が戻ったときの状態の再確認は `GET /sync`（操作に数えない。401・403 で失効・制限状態がわかる）に任せる |
| 背景の取り直しの印（v0.14、RV4-001。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕） | 利用者の操作によらず画面が自動で送る取り直しには、要求ヘッダー **`X-Background-Refresh: 1`** を付ける。対象：①変更確認（`GET /sync`）の結果による取り直し（ビュー #33・#41・#42・#43、設定 #44、名簿 #18、プロジェクト #19、開いているタスクの `GET /tasks/{id}`・#39 など）、②ウィンドウの焦点の戻り・通信の再接続による取り直し、③お知らせの定期の取り直し（#8）。**サーバーは、メソッドが GET でこのヘッダーの値が `1` のとき、権限表（2.8）の `activity` にかかわらず `activity: 'none'` として扱う**（`last_activity_at` を更新しない。NFR-009）。値が `1` 以外・ヘッダーがないときは、権限表の `activity` のまま。**GET 以外（`POST`・`PUT`・`PATCH`・`DELETE`）では無視する**（書き込みは常に権限表どおり）。印は操作に数えないことを求めるだけで、権限・状態の判定・回数制限・CSRF の検査は変えない（失効・制限状態のセッションには従来どおり 401・403）。印を付けても無操作の失効が早まるだけで延びることはないため、利用者が付け外しできても安全上の問題はない。**ログイン期限の予告の［続ける］（`GET /auth/session`）と、利用者の操作で送る要求には付けない**。画面の側も、印のある要求の応答では「最後の操作の時刻」を進めない（画面編 5.8）。試験：DB 試験で、印のある GET では `last_activity_at` が変わらず、印のない GET では変わること。印のある `PATCH` などは通常どおり数えること |
| 画面の配信（v0.18、RV6-004・SEC-115。発注者の決定〔2026-11-19〕） | **画面（`apps/web` のビルドの `dist`）は API と同じコンテナ・同じオリジンで配信する**（基本設計 3章、ADR-006 追記案「画面の配信」）。`index.html`（`/` と SPA のフォールバック）は `Cache-Control: no-cache`。ファイル名にハッシュの付いた資産（`/assets/…`）は `Cache-Control: public, max-age=31536000, immutable`。**SPA のフォールバック**：`GET`・`HEAD` で、`/api/`・`/healthz` で始まらず配信するファイルにない経路は `index.html`（200）。`/assets/` の下で見つからないファイルは 404（HTML を返さない）。`/api/` の下の未知の経路は従来どおり JSON の 404（`no-store`）。保守モードの 503 は `/api/v1` だけで、画面のファイルは保守中も配る（画面が SCR-E を出すため）。圧縮は gzip／br。試験（backend-developer）：各種の経路のキャッシュの値、フォールバックの対象と対象外、全応答のヘッダー（下の行） |
| セキュリティヘッダー（v0.18、SEC-092 ②・SEC-122・B-128。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-19〕） | **API・エラー・保守中・404・画面のファイルのすべての応答**に付ける：`Content-Security-Policy`、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`Cross-Origin-Opener-Policy`・`Cross-Origin-Resource-Policy`、`Permissions-Policy`、本番は `Strict-Transport-Security`。**CSP の値**は `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`（`default-src`・`base-uri` は `'none'`。画面が動くことは実装メモ W7-1 で確認済み）。値は **`packages/shared` の定数 `CONTENT_SECURITY_POLICY` の1か所** に置き、API のヘッダーと画面の確認スクリプト（`apps/web/scripts/check-csp.mjs`）がこれを読む（別に書かない。RV7-005）。`CSP_REPORT_ONLY=true` で `Content-Security-Policy-Report-Only` に切り替えられるが、**本番（`NODE_ENV=production`）で有効なときは起動時に warn のログと `securityEvent`（警報の元。名前は `SECURITY_LOG_EVENTS` に足す）を出す**（RV7-012。アラームは devops） |
| 開発時の入口（v0.5） | 開発時の API は `http://localhost:3000`（環境変数 `PORT`）。画面の開発サーバー（Vite）が `/api` を同じオリジンのまま転送する（CORS を使わない構成と Origin の検査を開発時も再現する。実装メモ W-3）。stg・本番は ALB の配下で同一オリジン |
| 試行回数の制限 | 接続元ごと：ログイン系（`/auth/login`・`/auth/mfa/*`・`/auth/password`・**`/auth/reauth`**〔v0.6、B-23。TOTP の照合で #5 と同じ性質〕）は1分あたり20回、その他は1分あたり600回を目安に 429 `RATE_LIMITED`（`Retry-After`）。台数ごとのメモリ上の数え方でよい（正確さより攻撃の遅延が目的。ADR-003。security-auditor が了承）。制作で対応：SEC-004（接続元 IP は ALB が付ける `X-Forwarded-For` の右端の値だけを使い、信頼するホップ数を1に固定（v0.4）。タスクは ALB のセキュリティグループからしか受け付けないため、右端の値は ALB が付けたものになる）、SEC-003（Argon2 の同時実行の上限と待ち行列、CSV 解析は worker thread、CSV 出力は利用者ごとに同時1本・分あたりの回数制限）、SEC-005（ロック中の ID への試行を接続元ごとにさらに絞る）。**v0.6（SEC-053④）：接続元に頼らない制限として、`/auth/mfa/*`（#5・#6・#7）と `/auth/reauth`（#64）は、利用者ごと（v0.8 で v0.6 の「セッションごと（セッションがなければ利用者 ID ごと）」を改めた。実装 B-29 は利用者 ID で数える。同じ利用者の複数のセッション・複数の接続元をまとめて数えるため、セッションごとより厳しい）に同時1件・1分あたり5件を目安に 429 `RATE_LIMITED`（`Retry-After`）**。超えた要求は照合せず、失敗回数に数えない。台数ごとのメモリでよい（主の防御は 4.1 の「ロックと失敗の数え方」の、同時の要求を含めて5回までの条件）。**v0.8（SEC-066）：この利用者ごとの制限は ECS のタスク（1台）ごとのメモリにあり、タスクが k 台なら同時の件数は最大 k 件、1分あたりは最大 5k 件になりうる。上限は DB の確保（データ編 2.2.3 の予約。失敗＋照合中が5件まで）が保証するため、安全性は保たれる（この制限は補助）。台数を増やしてもこの性質は変わらない** |
| 保守中 | 保守モードのとき、`/api/v1` の全 API が 503 `MAINTENANCE`（`Retry-After`）。`GET /notices/active` と `GET /healthz` は除く。**v0.6（SEC-052）：対象かどうかは照合したルートで決める**（下の行） |
| ルートによる判定（v0.6、SEC-052） | 回数制限の種別（ログイン系・その他）、保守モードの対象、`no-store` の付与、操作に数えるか、認可の方針は、**ルーターが照合したルート**（ルートの型。例 `/api/v1/auth/login`。Fastify の `req.routeOptions.url`、またはルートの宣言 `config.policy` に持たせた種別）で決める。**デコードしていない生の URL（`req.url`）の前方一致・文字列比較で決めない**（ルーターはパーセントデコードしてから照合するため、`/api/v1/auth/%6Cogin` が本物のルートに届くのに判定だけを外せる）。照合できない要求は、回数制限は「その他」、`no-store` は付ける。試験：`%6C`・`%61` などでエンコードしたパスでも、ログイン系の制限・保守の 503・`no-store` が掛かること |
| 冪等性 | 作成系に冪等キーは設けない（20人規模。二重送信は画面側で防ぐ）。ただし `POST /projects/{id}/members` と `DELETE …/members/{userId}` は再実行しても結果が同じ |
| 並べ替え（v0.8、B-44。#30・#47・#51 に共通） | 要求の `items` は **現在の有効な全件**（重複・他のプロジェクトの工程・削除済みを含まない）を新しい順に、各行の `version` つきで送る。一致しなければ 400 `VALIDATION_FAILED`（`errors[]` の `field` は `items`、`code` は `ORDER_MISMATCH`）。版が1つでも違えば 409 `VERSION_CONFLICT`（最初に違った行の最新の内容つき）。`sort_order` は **1 からの連番に振り直し**（削除で歯抜けになった番号も詰める）、**番号が変わる行だけ版を上げる**。`items` は最大 **1,000 件**（超えれば `TOO_LONG`）。更新は件数に比例する往復をロックの中で行わない（1文）。応答は更新後の全件。工程の並べ替えは変更履歴に残さない（A-10・データ編 2.10）。状態・区分の並べ替えは、並びが変わったときだけ監査ログ（`settings.*.reorder`）。**v0.9（SEC-076。PMO の決定）：区分の数・1プロジェクトの工程の数には上限を設けない**。件数の上限は、並べ替え（#30・#47・#51）と一括保存（#65・#66）の `items` の 1,000 件だけである（1,000 件を超えると並べ替え・一括保存ができなくなるが、20名規模の運用では起こらないものとして受け入れる）。状態は業務規則の 2〜10 個 |

### 2.2 共通のリソース形（レスポンス）

```ts
type UserRef   = { id: string; displayName: string };                 // 匿名化後は「匿名化済み-0001」
type CategoryRef = { id: string; name: string };
type StatusRef = { id: string; name: string; isDone: boolean };
type Project = {
  id; name; category: CategoryRef; description: string|null;
  startDate: string|null; endDate: string|null;
  isArchived: boolean; archivedAt: string|null;
  createdAt; updatedAt; lastUpdatedBy: UserRef|null; version: number;
};
type Process = { id; projectId; name; sortOrder: number; version: number; updatedAt; lastUpdatedBy: UserRef|null };
type ProcessListItem = Process & { taskCount: number };   // v0.8（W2-4）：工程一覧（#28）だけの形。削除されていない所属タスクの件数

// 一覧・詳細で共通のタスクの形。詳細（GET /tasks/{id} ほか）には memo・createdBy・createdAt も入る
type TaskListItem = {
  id: string; no: number;                        // no＝並べ替え後の結果の1からの連番（Excel の No.）。詳細・登録応答には無い
  project: { id; name; category: CategoryRef; isArchived: boolean };   // v0.12（RV3-018）：isArchived を追加
  process: { id; name } | null;
  name: string;
  status: StatusRef;
  plannedStartDate: string|null; plannedEndDate: string|null;
  plannedHours: string|null; actualHours: string|null;
  hoursVariance: string|null;                    // 予実差異（保存せず計算。どちらかが null なら null）
  plannedAssignee: UserRef|null; actualAssignee: UserRef|null;
  actualStartAt: string|null; actualEndAt: string|null;
  progress: number;                              // 0〜100
  lastUpdatedBy: UserRef; updatedAt: string;
  version: number;
};
type Task = Omit<TaskListItem,'no'> & { memo: string|null; createdBy: UserRef; createdAt: string };
```

- 期限切れ・期限間近の印は返さない。クライアントが共有の関数（データ編 2.12(3)）で、応答の `today`・`dueSoonDays` と `status.isDone` から判定する（DES-014）。
- 表示名は応答の時点の `users.display_name`。担当者・最終更新者・履歴の操作者は利用者 ID で持ち、匿名化が即時に反映される（DES-030）。
- **`project.isArchived`（v0.12、RV3-018。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：`TaskListItem`・`Task`（#33〜#37 の応答）の `project` に、応答の時点でそのプロジェクトがアーカイブ中かを入れる。画面は書き込みの操作を出すかどうかをこの値で決めてよく、そのために #19 を別に取らなくてよい。最後の判定はサーバー（409 `PROJECT_ARCHIVED`）。応答へのキーの追加なので互換あり（2.4）。かんばん（#41）のカードの `project` にも同じ `isArchived` を入れる（v0.13、PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）

### 2.3 ページング・並べ替え

| 項目 | 決定 |
|------|------|
| 方式 | 一覧は `limit`＋`offset`。応答は `{ items, total, limit, offset }`。タスク一覧は `limit` 既定 100・**最大 1,000**（基本設計 10.1）、`offset` は 0 以上。履歴・お知らせは `limit` 既定 50・最大 200。件数が小さいもの（プロジェクト・ユーザー・工程・設定・メンバー）はページングせず `{ items }` |
| 理由 | タスクは全体で 20,000件以下のため `offset` で十分に速く、仮想スクロール（TanStack Virtual）の続きの取得も単純。追加・削除が同時に起きると続きの取得で重複・欠落がありうるが、画面は ID で重複を除き、ポーリング（DES-061）の差分で補正する |
| 並べ替え | `sort=<項目>:<asc｜desc>`（1つだけ）。既定は `no:asc`（登録順＝Excel の No.）。**空（null）は昇順・降順とも常に末尾**（REQ-023）。同順位は登録順（`tasks.seq`）で安定させる。**v0.14（RV4-005。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）：「登録順」「No. の並び」はすべて `tasks.seq`（登録の順の単調増加の番号。一意。データ編 2.2.11）の昇順**。v0.13 までの「登録日時・ID」は、1つのトランザクションでまとめて登録した行の `created_at` が同じ時刻になり、並びがランダムな UUID で決まっていた（RV4-005）。`seq` は一覧・CSV などの応答には含めない（`no` は従来どおり並べ替え後の結果の連番）。~~例外：ガント #42 の各項目には `seq` を入れる（v0.15）~~ → **v0.16（SEC-095・B-93。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）：#42 も `seq` を返さず、応答の中だけの順位 `order`（0始まり。`seq` の昇順で、応答に含まれるタスクの中だけで数える）を返す**。全体で共通の連番は、見えない範囲のタスクの数の手がかりになるため、どの応答にも出さない（4.5） |
| 並べ替えに使える項目（`GET /tasks`） | `no`・`projectCategory`・`projectName`・`process`・`name`・`status`（状態の並び順）・`plannedStartDate`・`plannedEndDate`・`plannedHours`・`plannedAssignee`・`actualAssignee`（表示名順）・`actualStartAt`・`actualEndAt`・`actualHours`・`hoursVariance`・`progress`・`updatedAt`。文字列は日本語の照合順序（データ編 2.3） |

### 2.4 バージョニングと破壊的変更

| 項目 | 決定 |
|------|------|
| バージョン | URL の主バージョン（`/api/v1`）。画面（SPA）と API は同じコンテナで配信するが、**ブルー/グリーンの切り替えの前後や開いたままのタブで、旧版の画面と新版の API が混在する**ため、v1 の中では「互換を保つ変更だけ」を行う |
| 互換のある変更（v1 内で可） | 新しいエンドポイント、レスポンスへのキーの追加、リクエストの任意キーの追加、新しいエラーコードの追加（画面は未知の `code` を `status` に従う既定のメッセージで表示）、新しい列挙値の追加（出力）。**クライアントは未知のキー・列挙値を無視する** |
| 破壊的な変更（v1 では不可） | キー・エンドポイントの削除・改名、型や単位の変更、必須のリクエストキーの追加、入力検査の厳格化（これまで通っていた値を拒否する）、`code` の意味や HTTP ステータスの変更、既定の並び・絞り込みの変更 |
| 破壊的な変更の手順 | `/api/v2` を新設して並行運用し、画面を切り替えた後の次のリリースで v1 を削除する（最低でも1リリースの併存）。変更要求（CR）として扱い、本書・`openapi.yaml`・移行手順を更新する。**廃止の予告**：レスポンスヘッダー `Deprecation`・`Sunset` を付ける |
| 旧画面の検知 | 変更確認の応答（`GET /sync`）の `buildId` が、画面のビルド ID と違えば画面が「新しい版があります。再読み込みしてください」と知らせる（ADR-006 の ECS のブルー/グリーンとの組み合わせ）。`buildId` は環境変数 `BUILD_ID`（1〜64文字。未設定の既定は `dev`）。**v0.14（インクリメント4のセキュリティ監査 3.2「2. `buildId`」・7章。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）：本番では `BUILD_ID` を必須とし、デプロイの設定（タスク定義の環境変数。イメージごとに異なる値）に含める**（未設定だと `dev` のままで新しい版を検知できない。インクリメント7で devops-engineer が手順書と設定に入れる。ADR-006）。**v0.18（RV7-010。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-19〕）：画面のビルド ID は、ビルドのときに `VITE_BUILD_ID` を JavaScript の定数 `__BUILD_ID__` として埋め込み、あわせて `index.html` に `<meta name="build-id" content="…">` を出す**（同じ値。サーバーの `BUILD_ID` と同じビルドの出力から渡す）。画面は `__BUILD_ID__` を基準に `buildId` と比べる（`dev` のときは最初に見た `buildId` を基準にする従来の方式）。スモークテストは ~~`/sync` の `buildId` と meta の両方~~ **meta を、smoke のタスク定義の `BUILD_ID`（期待値）と比べる**（同日の PMO の再決定：`/sync` は認証が要り、スモークテストは資格情報を持たないため比べない。**認証なしの比較用の経路は作らない**。サーバーの `buildId` は従来どおり画面が `/sync` で比べる。ADR-006 追記案） |
| DB との関係 | DB のマイグレーションは「拡張→移行→縮小」（データ編 2.5）。API の互換と同じ考え方 |

### 2.5 エラー形式（RFC 9457＋`code`）

`Content-Type: application/problem+json; charset=utf-8`。

```json
{
  "type": "/problems/validation-failed",
  "title": "入力内容に誤りがあります",
  "status": 400,
  "detail": "2 件の項目を確認してください。",
  "instance": "/api/v1/tasks",
  "code": "VALIDATION_FAILED",
  "requestId": "0b7e9a4e-2f2c-4b6f-9d0a-6f0f1f1b7a11",
  "errors": [
    { "field": "plannedEndDate", "code": "DATE_ORDER", "message": "予定終了日は予定開始日以後の日付にしてください" },
    { "field": "plannedHours", "code": "DECIMAL_SCALE", "message": "予定工数は小数第2位までで入力してください" }
  ]
}
```

| メンバー | 内容 |
|---------|------|
| `type` | `/problems/<code を小文字ハイフン区切りにしたもの>`（相対 URI。文書ページがなくてもよい） |
| `title`・`detail` | **日本語で利用者にそのまま見せられる文**。SQL・スタックトレース・ファイルパス・内部の ID を入れない |
| `status` | HTTP のステータスコードと同じ |
| `code` | 機械判定用（必須。2.6 の一覧）。画面は `code` でメッセージと動作（409 のダイアログ、401 でログイン画面、403 の制限で該当画面へ）を決める |
| `requestId` | 想定外のエラー（500）では **これだけ** を利用者に示す。ログ（CloudWatch Logs）と `X-Request-Id` に同じ値 |
| `errors` | `VALIDATION_FAILED`（項目ごと：`field`・`code`・`message`。`field` は `plannedEndDate`・`items[0].version` の形）と `CSV_VALIDATION_FAILED`（行ごと：`row`・`no`・`field`・`value`・`code`・`message`・`hint`）で使う。`value`＝セルの元の値（先頭100文字。ファイル全体の誤りは `null`）、`hint`＝直し方の文（任意。5.4）。v0.2 で追加（整合性チェック D-13） |
| `conflict` | `VERSION_CONFLICT` で使う（2.7 の形） |

**409 `VERSION_CONFLICT` の本文（REQ-054・REQ-055、基本設計 10.1）**

```json
{
  "type": "/problems/version-conflict", "title": "他の人が先に更新しています", "status": 409,
  "detail": "山田（営業）さんが 2026-11-14 10:23:05 に更新しています。最新の内容を読み込んでください。",
  "code": "VERSION_CONFLICT", "requestId": "…",
  "conflict": {
    "resource": "task", "id": "…",
    "deleted": false,
    "currentVersion": 6,
    "lastUpdatedBy": { "id": "…", "displayName": "山田（営業）" },
    "lastUpdatedAt": "2026-11-14T10:23:05+09:00",
    "current": { /* Task（現在の内容）。deleted が true のときは null */ }
  }
}
```

- 最終更新者・日時は、更新した人の表示名（匿名化後はその名前）。`current` は **その利用者が参照できる場合だけ** 入れる（認可の後に作るので、参照できない資源の存在は 404 で隠れたまま）。
- 画面は入力中の値を残し、ドラッグなら元の位置に戻す（REQ-055。画面の仕事）。`PATCH` と `/move` と `DELETE` のすべてで同じ形。

### 2.6 エラーコード一覧

HTTP ステータスごとの `code`。★は ADR-009 の例にない追加。

| HTTP | `code` | 意味・使う場面 |
|------|--------|---------------|
| 400 | `VALIDATION_FAILED` | 入力条件の違反（REQ-014）。`errors[]` の `code` は 2.6.1 |
| 400 | `MALFORMED_REQUEST` ★ | JSON として読めない、必須のボディがない、要求の形そのものが不正。**v0.8（B-43）：名前の決まったクエリ（`version`・`moveTasksToNone`・`includeArchived`・`limit`・`offset` など）の欠落・形式の誤りと未知のクエリは、項目つきの `VALIDATION_FAILED`** |
| 400 | `CSV_VALIDATION_FAILED` | CSV の検査エラー（REQ-049）。`errors[]` に行ごと。CSV のエラーコードは 5.4 |
| 400 | `IMPORT_MAPPING_INCOMPLETE` ★ | 担当者名の対応付けが一致しない名前すべてに指定されていない（確定前） |
| 400 | `IMPORT_MEMO_OVERFLOW` ★ | 移行元の担当者名をメモに追記するとメモが 2,000 文字を超える行がある（`errors[]` に行） |
| 400 | `CURRENT_PASSWORD_INCORRECT` ★ | パスワード変更で現在のパスワードが違う（失敗回数に数える。401 にしないのは、画面がログイン画面へ戻らないため） |
| 401 | `UNAUTHENTICATED` | 未ログイン、セッション切れ（無操作60分・絶対12時間）、無効化された利用者 |
| 401 | `LOGIN_FAILED` | ID またはパスワードの誤り（**どちらかは区別しない**。存在しない ID・無効な利用者も同じ） |
| 401 | `ACCOUNT_LOCKED` | 5回続けて失敗して15分ロック中（存在しない ID も同じ応答）。`retryAfterSeconds`（ヘッダー `Retry-After` も）。セッションのある要求で返ったときは、画面はセッションの終了として SCR-01 へ（v0.6、RV1-005。2.7） |
| 401 | `INITIAL_PASSWORD_EXPIRED` | 初期パスワードが72時間を過ぎている（パスワードが正しいときだけ返す。REQ-058）。セッションのある要求では失効として返し、セッションを削除する（2.7。画面は SCR-01 へ） |
| 401 | `MFA_CODE_INVALID` ★ | 第二要素のコードの誤り・再利用された区間（失敗回数に数える） |
| 401 | `MFA_ENROLLMENT_CODE_INVALID` ★ | 第二要素の登録コードの誤り（失敗回数に数える。v0.3、SEC-001） |
| 401 | `MFA_ENROLLMENT_CODE_EXPIRED` ★ | 登録コードがない・期限（24時間）切れ・使用済み。他の管理者に発行し直してもらう（v0.3） |
| 403 | `FORBIDDEN` | 権限がない（4.1 の権限表）。ID の存在は伏せない必要のない操作（管理者専用の API など） |
| 403 | `PASSWORD_CHANGE_REQUIRED` | 初期パスワードのまま。パスワード変更以外を拒否（REQ-006） |
| 403 | `MFA_VERIFICATION_REQUIRED` ★ | 登録済みの管理者が、まだ第二要素を確認していない |
| 403 | `MFA_ENROLLMENT_REQUIRED` | 管理者が第二要素の登録を終えていない（REQ-059） |
| 403 | `CSRF_TOKEN_INVALID` ★ | CSRF トークンの欠落・不一致、Origin の不一致 |
| 403 | `REAUTH_REQUIRED` ★ | 重要な管理操作（#10 の管理者の登録・#12 の権限の変更・**対象が管理者の #13・#14**〔v0.7、C-26〕・#15・#16・#17・#62）で、直近5分以内の再認証（#64）がない。画面は確認コードの入力を求め、成功したら同じ要求を送り直す（v0.3、SEC-007） |
| 403 | `SELF_OPERATION_NOT_ALLOWED` ★ | 自分自身への管理操作（権限の変更・無効化・パスワード再設定・第二要素の初期化）。REQ-060 |
| 404 | `NOT_FOUND` | 対象がない、または **参照できない**（メンバーでないプロジェクトのタスクなど。存在を知らせない。NFR-010） |
| 409 | `VERSION_CONFLICT` | 版番号の不一致、削除済み（`conflict.deleted`）。2.5 |
| 409 | `PROJECT_ARCHIVED` | アーカイブ中のプロジェクトへの書き込み（読み取り専用。REQ-008）。**ADR-009 は 403 の行に書くが、基本設計 DES-006 に従い 409**（データ編 3章 P-4） |
| 409 | `STATUS_IN_USE` | タスクが残る状態の削除（REQ-017）。件数は problem の最上位の `taskCount`（v0.8、B-48）。一括保存 #65 では、使用中の行の合計の `taskCount` に `inUse[]`（行ごとの `id`・`name`・`taskCount`）を添える（v0.11、RV2-017(b)。4.7） |
| 409 | `STATUS_COUNT_OUT_OF_RANGE` ★ | 状態を2段階未満・11段階以上にする操作（REQ-017） |
| 409 | `STATUS_DONE_REQUIRED` ★ | 完了扱いの状態が0になる操作（データ編 J-2） |
| 409 | `CATEGORY_IN_USE` | プロジェクトが使っている区分の削除（REQ-020）。件数は problem の最上位の `projectCount`（アーカイブ中も数える。v0.8、B-48）。一括保存 #66 では、使用中の行の合計の `projectCount` に `inUse[]`（行ごとの `id`・`name`・`projectCount`）を添える（v0.11、RV2-017(b)。4.7） |
| 409 | `PROCESS_HAS_TASKS` ★ | 所属タスクのある工程の削除で、`moveTasksToNone=true` の指定がない（problem の最上位の `taskCount`。削除済みのタスクは数えない。REQ-013） |
| 409 | `DUPLICATE_VALUE` ★ | 一意制約の違反（ログイン ID・表示名・プロジェクト名・区分名・状態名・工程名）。`errors[]` に項目 |
| 409 | `POSITION_STALE` ★ | かんばんの移動で、前後に指定したカードがもうその列にない・参照できない・順序が合わない（**v0.12：「順序が合わない」は、両方を指定して直前が直後より前にないこと。隣り合っていないことは誤りにしない**。#37）。画面は最新を読み込む（DES-065） |
| 409 | `USER_ACTIVE` ★ | 有効な利用者の匿名化 |
| 409 | `USER_ANONYMIZED` ★ | 匿名化済みの利用者への編集（#12）・無効化（#13）・再有効化（#14）・パスワード再設定（#15）・匿名化（#17）（B-25⑤）。**v0.8（B-39。PMO の決定）：「メンバー追加」を外した**。匿名化済みの利用者は必ず無効なので、メンバー追加（#26）は無効な利用者と同じ 400 `VALIDATION_FAILED`（`errors[]` の `userId`・`USER_INACTIVE`）になる |
| 409 | `MFA_ALREADY_ENROLLED` ★ | 登録済みの管理者が登録を始めた |
| 409 | `MFA_ENROLLMENT_NOT_STARTED` ★ | 登録の開始前に確認コードを送った |
| 409 | `IMPORT_EXPIRED` ★ | 取り込みの一時データが期限（24時間）切れ・破棄済み |
| 409 | `IMPORT_ALREADY_COMMITTED` ★ | 確定済みの取り込みの再確定 |
| 409 | `IMPORT_IN_PROGRESS` ★ | ほかの取り込みの確定が実行中（確定の同時実行は全体で1本。v0.3、SEC-002。**v0.16、RV5-004：ECS のタスクをまたいで、取り込み専用の DB のロックで判定**。#62） |
| 409 | `IMPORT_STALE` ★ | 検査の後で設定・プロジェクトが変わり、確定できない（状態名の削除、案件名のプロジェクトの新規作成・アーカイブなど）。0件登録。もう一度アップロードする |
| 413 | `FILE_TOO_LARGE` | CSV が 5MB 超 |
| 413 | `PAYLOAD_TOO_LARGE` ★ | JSON の本文が 1MB 超（`FILE_TOO_LARGE` は CSV のアップロード専用。実装 `errors.ts`・RV0-012。v0.22 で本書に追記。互換のある追加） |
| 415 | `UNSUPPORTED_MEDIA_TYPE` ★ | `Content-Type` が違う |
| 429 | `RATE_LIMITED` | 試行回数の制限（`Retry-After`）。**v0.16：同じ利用者の CSV の検査（#59）・出力（#58。SEC-098 ①）が実行中のときも**。**v0.18：#58 の1分5回・全体の同時2本（暫定値。4.9）のときも。理由は区別しない** |
| 500 | `INTERNAL_ERROR` | 想定外。利用者には `requestId` だけを示す |
| 503 | `MAINTENANCE` | 保守中（`Retry-After`） |
| 503 | `SERVICE_BUSY` ★ | 書き込みのロックを3秒以内に取れない、または書き込みの同時待ちが上限（5）を超えた（`Retry-After: 2`。v0.3、SEC-002・ADR-005）。画面は「混み合っています。もう一度操作してください。」で入力を残す |

**2.6.1 項目単位のコード（`VALIDATION_FAILED` の `errors[].code`）**

`REQUIRED`（必須が空）、`INVALID_TYPE`（型が違う）、`INVALID_FORMAT`（形式が不正：日付・日時・工数・UUID・制御文字。**v0.9（SEC-069）：双方向の制御文字・ゼロ幅の文字・行と段落の区切り〔U+2028・U+2029〕を含む文字列も**。**v0.12（SEC-078 の実装 B-69・SEC-085）：1行の項目は Unicode の書式文字〔`\p{Cf}`〕のすべて・ハングルの埋め字・タグの文字・U+034F・U+17B4・U+17B5・U+2800 も。異体字セレクタは許す**。範囲はデータ編 2.12(1) の「受け付けない文字」）、`TOO_LONG`、`TOO_SHORT`、`OUT_OF_RANGE`（範囲外：工数・進捗率・日数・日付の範囲）、`DECIMAL_SCALE`（工数が小数第3位以下）、`DATE_ORDER`（予定終了日 < 予定開始日、プロジェクトの終了日 < 開始日）、`DATETIME_ORDER`（実績終了 < 実績開始）、`INVALID_REFERENCE`（状態・工程・区分・利用者がない／削除済み）、`NOT_A_MEMBER`（担当者がプロジェクトのメンバーでない）、`USER_INACTIVE`（無効・匿名化済みの利用者）、`UNKNOWN_FIELD`、`DUPLICATE`（`DUPLICATE_VALUE` の項目）、`ORDER_MISMATCH`（並べ替えの一覧が現在の全件と一致しない）。パスワードの条件：`PASSWORD_TOO_SHORT`・`PASSWORD_TOO_LONG`・`PASSWORD_NEEDS_LETTER_AND_DIGIT`・`PASSWORD_SAME_AS_LOGIN_ID`・`PASSWORD_SAME_AS_CURRENT`・`PASSWORD_TOO_COMMON`・`PASSWORD_BREACHED`（NFR-008。メッセージは条件を具体的に書く）。

### 2.7 セッションの状態と、状態による制限（DES-053）

サーバーは **すべての認証済みの要求の前** に、セッションと利用者を DB から読み、次の状態を判定する（画面の送る値を信じない。NFR-010）。優先順位は上から。

| 状態（`session.state`） | 判定 | 許される API（それ以外は下の表の 403） |
|----------------------|------|---------------------------------------|
| （失効） | セッションがない／無操作60分／絶対12時間／利用者が無効／初期パスワードの期限切れ（`must_change_password` で `initial_password_expires_at` を過ぎた）／**制限状態（下の3つ）のまま、そのセッションの作成から15分**（各段階の完了でセッションを再発行するので段階ごとに15分。v0.2、整合性チェック D-02） | なし → 401（`UNAUTHENTICATED`。期限切れは `INITIAL_PASSWORD_EXPIRED`）。該当セッションを削除 |
| `mfa_verification_required` | 管理者で、第二要素が登録済み（`totp_enrolled_at` あり）かつ、このセッションが未確認（`mfa_verified_at` なし） | `POST /auth/mfa/verify`、`POST /auth/logout`、`GET /auth/session`、`GET /notices/active` |
| `password_change_required` | `must_change_password = true` | `POST /auth/password`、`POST /auth/logout`、`GET /auth/session`、`GET /notices/active` |
| `mfa_enrollment_required` | 管理者で、第二要素が未登録（登録の途中を含む） | `POST /auth/mfa/enroll`、`POST /auth/mfa/enroll/confirm`、`POST /auth/logout`、`GET /auth/session`、`GET /notices/active` |
| `ok` | 上のどれでもない | 権限表（2.8）に従う全 API |

| 制限中に許されない API を呼んだとき | HTTP・`code` |
|-----------------------------------|-------------|
| `mfa_verification_required` | 403 `MFA_VERIFICATION_REQUIRED` |
| `password_change_required` | 403 `PASSWORD_CHANGE_REQUIRED` |
| `mfa_enrollment_required` | 403 `MFA_ENROLLMENT_REQUIRED` |

```mermaid
stateDiagram-v2
  [*] --> 判定: POST /auth/login 成功（新しいセッション）
  判定 --> mfa_verification_required: 管理者・登録済み
  判定 --> password_change_required: 初期パスワード（管理者は登録済みなら第二要素の後）
  判定 --> mfa_enrollment_required: 管理者・未登録（パスワード変更の後）
  判定 --> ok: 上のどれでもない
  mfa_verification_required --> password_change_required: verify 成功・初期パスワード
  mfa_verification_required --> ok: verify 成功
  password_change_required --> mfa_enrollment_required: password 成功・管理者で未登録
  password_change_required --> ok: password 成功
  mfa_enrollment_required --> ok: enroll/confirm 成功
  ok --> [*]: ログアウト・失効
```

- **順序の決定（データ編 P-3。v0.2 で採用し、基本設計 5.5・ADR-003・画面 4.1 を同じ順序に更新。security-auditor の確認待ち）**：登録済みの管理者は「第二要素の確認 → パスワード変更」の順。第二要素なしでパスワードを変えられないようにするため。未登録の管理者は「パスワード変更 → 第二要素の登録」。
- 判定は **各要求で DB から再計算** する。管理者が権限を変更・無効化・初期化した場合、対象のセッションはすべて削除される（ADR-003）。権限を管理者に変えられた利用者は、次の要求から `mfa_enrollment_required` になる。
- 利用者本人の「自分のパスワード変更」（SCR-04）は、初回（`password_change_required`）と任意の変更（`ok`）の両方で `POST /auth/password` を使う。
- **期限の数え方（v0.6、B-20②）**：上の図の矢印（段階の完了）でセッションを作り直しても、**絶対期限（12時間）は `POST /auth/login` の成功で作ったセッションのものを引き継ぐ**。制限状態の15分は段階ごと（作り直したセッションの作成時刻から）。無操作60分は最後の操作から。したがって、段階を何度進めても、ログインから12時間を超えてセッションは続かない。
- **セッションのある要求で返る 401（v0.6、RV1-005）**：`UNAUTHENTICATED`・`INITIAL_PASSWORD_EXPIRED`（失効。セッションを削除）に加え、`ACCOUNT_LOCKED`（#4・#5・#6・#7・#64。5回目の失敗ではセッションを削除。すでにロック中で照合しなかった場合はセッションを残すが、ロックの間はこのセッションで同じ操作を続けられない）も、**画面はセッションの終了として扱い SCR-01 へ移す**（画面編 4.2・5.13）。`POST /auth/login` の `ACCOUNT_LOCKED`・`INITIAL_PASSWORD_EXPIRED` は、ログイン画面の中の誤りとして表示する。

### 2.8 認可マトリクス（4.1 の権限表との対応）

記号：○＝実行できる、×＝拒否（403 `FORBIDDEN`）、**○(M)**＝メンバーのプロジェクトの範囲で実行できる（メンバーでないプロジェクトは 404 `NOT_FOUND`）、**○(MFA)**＝管理者のみ・第二要素が必要。未認証は `GET /notices/active`・`POST /auth/login`・`GET /healthz` だけ許す。

| 操作（4.1 の行） | 管理者 | 担当者 | 閲覧者 | 対応する API（3章の番号） |
|----------------|:------:|:------:|:------:|------------------------|
| ログイン・ログアウト・自分の状態の取得 | ○ | ○ | ○ | 1・2・3 |
| 自分のパスワード変更（4.1） | ○ | ○ | ○ | 4 |
| ログイン時の多要素認証・登録（4.1、REQ-059） | ○(MFA) 必須 | 対象外（呼ぶと 403） | 対象外（呼ぶと 403） | 5・6・7 |
| ユーザーの登録・無効化・権限変更・パスワード再設定（4.1） | ○ | × | × | 9〜15・17 |
| 他の利用者の多要素認証の初期化（4.1、REQ-060） | ○（自分以外） | × | × | 16 |
| 重要な管理操作の前の再認証（v0.3、SEC-007） | ○(MFA) | 対象外（呼ぶと 403） | 対象外（呼ぶと 403） | 64 |
| ユーザーの匿名化（NFR-020） | ○ | × | × | 17 |
| 担当者の選択・絞り込み用の名簿 | ○（全員） | ○（共有プロジェクトの人） | ○（同左） | 18 |
| 状態・区分・期限間近日数の設定（4.1。v0.9：一括保存 #65・#66 を含む） | ○ | × | × | 45〜53・65・66 |
| 設定の参照（状態・区分・期限間近日数） | ○ | ○ | ○ | 44 |
| お知らせの登録・編集・一覧（管理） | ○ | × | × | 54〜56 |
| お知らせの表示（全画面・ログイン前） | 認証なしで ○ | ○ | ○ | 8 |
| プロジェクトの作成・編集・アーカイブ・メンバー割り当て（4.1） | ○ | × | × | 20・22〜24・26・27 |
| 参照できるプロジェクト（4.1） | すべて | ○(M) | ○(M) | 19・21・25 |
| 工程の登録・編集・削除・並べ替え（4.1） | ○ | × | × | 29〜32 |
| 工程の参照 | ○ | ○(M) | ○(M) | 28 |
| タスクの登録・編集・状態変更・ガントでの日程変更・かんばんの移動（4.1） | ○ | ○(M) | × | 34・36・37 |
| タスクの削除（4.1。U-12 暫定） | ○ | × | × | 38 |
| タスクの参照（一覧・かんばん・ガント・ダッシュボード・詳細） | ○ | ○(M) | ○(M) | 33・35・41〜43 |
| CSV 出力（4.1） | ○ | ○(M) | ○(M) | 58 |
| CSV 取り込み（4.1） | ○ | × | × | 59〜63 |
| 変更履歴の参照（タスクごと。4.1） | ○ | ○(M) | ○(M) | 39 |
| プロジェクトの変更履歴（削除済みを含む。REQ-046） | ○ | × | × | 40 |
| 変更確認（ポーリング） | ○ | ○(M) | ○(M) | 57 |
| アーカイブ中のプロジェクトへの書き込み | 復元以外は 409 `PROJECT_ARCHIVED`（全権限） | 同左 | 同左 | 20〜38（該当） |

**判定の順序**（基本設計 6章。すべて policy モジュールの1か所。画面の値を信じず、対象をサーバーで読み直す）：

1. セッションの有効性 → 失効なら 401
2. セッション状態による制限（2.7）→ 403 の状態別 `code`
3. CSRF（変更系）→ 403 `CSRF_TOKEN_INVALID`
4. **操作の権限（上の表の権限の列）** → 足りなければ 403 `FORBIDDEN`（管理者専用の API は、対象が存在するかにかかわらず同じ 403）
   - 4a. **重要な管理操作の再認証**（v0.3、SEC-007）→ `sessions.reauth_at` が5分より前なら 403 `REAUTH_REQUIRED`。対象の操作は #64 の「対象の操作」。**#13・#14 は対象の利用者が管理者のときだけ**（v0.7、C-26）で、対象の `role` はサーバーで読んで決める（画面の値を信じない。存在しない ID は 4a の前に 404）。書き込みのトランザクションの中で対象を読み直したときに `role` が変わっていれば、読み直した値で判定し直す
5. **対象のプロジェクトのメンバーか**（管理者以外）→ 違えば 404 `NOT_FOUND`（存在を知らせない）。他のプロジェクトのタスク・工程の ID を送っても同じ
6. アーカイブ中か（書き込み）→ 409 `PROJECT_ARCHIVED`
7. 入力検査 → 400。版番号の照合 → 409

**判定の順序の具体化（v0.8、B-38。実装と照合して一致を確認）**：

| 対象 | 順序 |
|------|------|
| プロジェクトに属する書き込み（#22〜#24・#26・#27・#29〜#32） | 1〜4a（ガード：回数制限 → セッション → 状態 → CSRF → 権限 → 再認証）→ 実行者の読み直し（下の B-50）→ **対象の存在（404。管理者以外はメンバーでなくても 404＝5）→ アーカイブ中（409 `PROJECT_ARCHIVED`＝6）→ 入力の検査（400＝7）→ 版番号（409 `VERSION_CONFLICT`＝7）**。したがってアーカイブ中のプロジェクトには、本文が空でも版が古くても 409 `PROJECT_ARCHIVED` が返る（例外は復元 #24）。入力の検査は書き込みのロックを取る前に済ませ、違反の応答だけをこの順序まで遅らせてよい（ロックの中で CPU の処理をしない） |
| アーカイブの概念がない管理者の書き込み（設定 #45〜#53・#65・#66・お知らせ #55・#56） | ガード → 実行者の読み直し → **入力の検査（400）→ 対象の存在（404）→ 版番号（409）**。いずれも管理者専用の API で、存在を伏せる必要がない（2.6 の `FORBIDDEN` の行と同じ考え方）ため、入力の検査を先にしてよい |
| 共通 | パスの ID が UUID の形でなければ 404（2.1）。業務規則の 409（`STATUS_IN_USE` など）は版番号の照合の後（4.7 #48 の順） |

- 権限（4）がメンバー（5）より先のため、閲覧者が書き込み API を呼ぶと、メンバーかどうかにかかわらず 403 になる。これは操作の種類の話で、資源の存在を漏らさない。
- 権限の表（4.1）は共有パッケージの1つの表（`permissions.ts`）で持ち、判定はこの表を参照する。権限表の全セル（○・×）× 3権限の自動試験を作る（NFR-010・REQ-005）。**v0.8（B-36）の状況**：表と全セルの試験（未ログイン・制限状態・CSRF なしを含む）は #8・#19〜#32・#44〜#56 で済み。#1〜#7・#9〜#18・#64 は各ルートの宣言のままで、表へ移して試験を広げる作業は後続のインクリメントで行う（完了条件はこの行のまま：最終的に全64本）。**v0.9（PMO の決定）**：①新しい #65・#66 は最初から表に載せ、全セルの試験の対象にする（表は 30 行）。②**#1〜#7・#9〜#18・#64 の表への移行は、インクリメント3で行う**（RV2-005(c)）。完了条件は **全66本** が表にあり、全セルの試験があること。**v0.12（B-61）の状況**：移行は完了。表は実装済みの全55行（#1〜#38・#41・#44〜#56・#64〜#66）で、ロールのほかに「許す状態」（`states`）・再認証（`reauth`。`'conditional'` はハンドラが判定）・最後の操作の扱い（`activity`）・`optionalSession` も表の行が持つ。`LEGACY_ROUTE_POLICIES` は空。残りの API（#39・#40・#42・#43・#57〜#63）は実装と同時に表へ載せ、全セルの試験に加える。
- **方針は表だけから作る（v0.12、SEC-086・RV3-009。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：`policyFor(番号)` は **上書き（`overrides`）の引数を持たない**。ルートの宣言の中身（ロール・状態・再認証・最後の操作の扱い）は表の行と必ず同じで、ルートごとに緩めることも厳しくすることもできない（変えるときは表の行を変え、全セルの試験で確かめる）。`policyFor` が返す値とその配列（`roles`・`states`）は `Object.freeze` で凍結し、登録時の検査（`enforceRoutePolicies`）は凍結されていない方針を拒否する。試験：凍結の確認、`activity` の値が表と一致すること（全セルの試験が捕まえない項目）。
- **実行者の読み直し（v0.8、B-50。4.2 の RV1-007 を広げた）**：管理者だけの書き込みは **すべて**（ユーザー管理に加え、プロジェクトの作成・編集・アーカイブ・復元・メンバー、工程、設定、お知らせ）、書き込みのトランザクションの最初（直列化のロックの中）で実行者がまだ有効な管理者かを読み直し、そうでなければ 403 `FORBIDDEN`（共通部品 `assertActorStillAdmin`）。

## 3. エンドポイント一覧（DES-054〜063）

全 **66 本**（`/api/v1` 配下。ほかに `/healthz`。v0.3 で #64、**v0.9 で #65・#66**〔状態・区分の一括保存。RV2-002〕を追加）。権限の略号：**A**＝管理者、**M**＝担当者（メンバーのプロジェクト）、**V**＝閲覧者（同）、**全**＝ログイン済みの全員（状態が `ok`。範囲は各 API）、**公**＝認証なし。状態による制限（2.7）がある API は「状態」の列に書く。

| # | メソッド | パス | 概要 | 権限 | DES | 対応 REQ / NFR |
|---|---------|------|------|------|-----|--------------|
| 1 | POST | `/auth/login` | ログイン | 公 | DES-054 | REQ-001、REQ-058、REQ-059、NFR-008 |
| 2 | POST | `/auth/logout` | ログアウト | 全（どの状態でも） | DES-054 | REQ-002 |
| 3 | GET | `/auth/session` | 自分・セッション状態・CSRF トークンの取得 | 全（どの状態でも） | DES-054 | REQ-006、REQ-059 |
| 4 | POST | `/auth/password` | 自分のパスワード変更（初回を含む） | 全（`password_change_required` または `ok`） | DES-054 | REQ-006、NFR-008 |
| 5 | POST | `/auth/mfa/verify` | ログイン時の第二要素の確認 | A（`mfa_verification_required`） | DES-054 | REQ-059 |
| 6 | POST | `/auth/mfa/enroll` | 第二要素の登録の開始（秘密の発行） | A（`mfa_enrollment_required`） | DES-054 | REQ-059 |
| 7 | POST | `/auth/mfa/enroll/confirm` | 登録の確認（コードの入力） | A（`mfa_enrollment_required`） | DES-054 | REQ-059 |
| 8 | GET | `/notices/active` | 表示中のお知らせ（ログイン前を含む） | 公 | DES-059 | NFR-023 |
| 9 | GET | `/users` | ユーザー一覧（管理） | A | DES-055 | REQ-003 |
| 10 | POST | `/users` | ユーザー登録 | A | DES-055 | REQ-003、REQ-058 |
| 11 | GET | `/users/{id}` | ユーザー詳細 | A | DES-055 | REQ-003 |
| 12 | PATCH | `/users/{id}` | 表示名・権限の変更 | A | DES-055 | REQ-003、REQ-005 |
| 13 | POST | `/users/{id}/deactivate` | 無効化 | A | DES-055 | REQ-004 |
| 14 | POST | `/users/{id}/activate` | 再有効化 | A | DES-055 | REQ-004 |
| 15 | POST | `/users/{id}/password-reset` | パスワード再設定（新しい初期パスワード） | A | DES-055 | REQ-006、REQ-058 |
| 16 | POST | `/users/{id}/mfa-reset` | 第二要素の初期化 | A（自分以外） | DES-055 | REQ-060 |
| 17 | POST | `/users/{id}/anonymize` | 匿名化 | A | DES-055 | NFR-020 |
| 18 | GET | `/users/directory` | 担当者・絞り込み用の名簿 | 全 | DES-055 | REQ-010、REQ-022 |
| 19 | GET | `/projects` | プロジェクト一覧 | 全（M・V はメンバーのみ） | DES-056 | REQ-007〜009 |
| 20 | POST | `/projects` | プロジェクト作成 | A | DES-056 | REQ-007 |
| 21 | GET | `/projects/{id}` | プロジェクト詳細 | 全（メンバー） | DES-056 | REQ-007 |
| 22 | PATCH | `/projects/{id}` | プロジェクト編集 | A | DES-056 | REQ-007 |
| 23 | POST | `/projects/{id}/archive` | アーカイブ | A | DES-056 | REQ-008 |
| 24 | POST | `/projects/{id}/restore` | 復元 | A | DES-056 | REQ-008 |
| 25 | GET | `/projects/{id}/members` | メンバー一覧 | 全（メンバー） | DES-056 | REQ-009、REQ-010 |
| 26 | POST | `/projects/{id}/members` | メンバー追加 | A | DES-056 | REQ-009 |
| 27 | DELETE | `/projects/{id}/members/{userId}` | メンバー除外 | A | DES-056 | REQ-009 |
| 28 | GET | `/projects/{id}/processes` | 工程一覧 | 全（メンバー） | DES-056 | REQ-013 |
| 29 | POST | `/projects/{id}/processes` | 工程の登録 | A | DES-056 | REQ-013 |
| 30 | PUT | `/projects/{id}/processes/order` | 工程の並べ替え | A | DES-056 | REQ-013 |
| 31 | PATCH | `/processes/{id}` | 工程の編集（名前） | A | DES-056 | REQ-013 |
| 32 | DELETE | `/processes/{id}` | 工程の削除 | A | DES-056 | REQ-013 |
| 33 | GET | `/tasks` | タスク一覧（絞り込み・並べ替え・ページ） | 全（メンバー） | DES-058 | REQ-021〜025、REQ-033、NFR-001 |
| 34 | POST | `/tasks` | タスク登録 | A・M | DES-057 | REQ-010、REQ-014、REQ-029 |
| 35 | GET | `/tasks/{id}` | タスク詳細 | 全（メンバー） | DES-057 | REQ-032、REQ-015 |
| 36 | PATCH | `/tasks/{id}` | タスク編集（状態・日程を含む） | A・M | DES-057 | REQ-011、REQ-018、REQ-019、REQ-037、REQ-054 |
| 37 | POST | `/tasks/{id}/move` | かんばんの移動（状態の変更と順序） | A・M | DES-057 | REQ-027、REQ-028、REQ-031、REQ-055 |
| 38 | DELETE | `/tasks/{id}` | タスク削除（論理削除） | A | DES-057 | REQ-012 |
| 39 | GET | `/tasks/{id}/history` | タスクの変更履歴 | 全（メンバー） | DES-060 | REQ-045 |
| 40 | GET | `/projects/{id}/history` | プロジェクトの変更履歴（削除済みを含む） | A | DES-060 | REQ-046 |
| 41 | GET | `/views/kanban` | かんばん用データ | 全（メンバー） | DES-058 | REQ-025〜026、REQ-030、REQ-033、NFR-001 |
| 42 | GET | `/views/gantt` | ガント用データ | 全（メンバー） | DES-058 | REQ-035、REQ-036、REQ-039 |
| 43 | GET | `/views/dashboard` | ダッシュボード用データ | 全（メンバー） | DES-058 | REQ-041、REQ-042 |
| 44 | GET | `/settings` | 状態・区分・期限間近日数 | 全 | DES-059 | REQ-016、REQ-017、REQ-020、REQ-043 |
| 45 | POST | `/settings/statuses` | 状態の追加 | A | DES-059 | REQ-017 |
| 46 | PATCH | `/settings/statuses/{id}` | 状態の名称・完了扱いの変更 | A | DES-059 | REQ-017 |
| 47 | PUT | `/settings/statuses/order` | 状態の並べ替え | A | DES-059 | REQ-017 |
| 48 | DELETE | `/settings/statuses/{id}` | 状態の削除 | A | DES-059 | REQ-017 |
| 49 | POST | `/settings/categories` | 区分の追加 | A | DES-059 | REQ-020 |
| 50 | PATCH | `/settings/categories/{id}` | 区分の名称変更 | A | DES-059 | REQ-020 |
| 51 | PUT | `/settings/categories/order` | 区分の並べ替え | A | DES-059 | REQ-020 |
| 52 | DELETE | `/settings/categories/{id}` | 区分の削除 | A | DES-059 | REQ-020 |
| 53 | PATCH | `/settings/due-soon-days` | 期限間近日数の変更 | A | DES-059 | REQ-043 |
| 54 | GET | `/notices` | お知らせの一覧（管理） | A | DES-059 | NFR-023 |
| 55 | POST | `/notices` | お知らせの登録 | A | DES-059 | NFR-023 |
| 56 | PATCH | `/notices/{id}` | お知らせの編集・終了 | A | DES-059 | NFR-023 |
| 57 | GET | `/sync` | 変更確認（差分取得） | 全（メンバー） | DES-061 | REQ-056 |
| 58 | GET | `/tasks/export` | CSV 出力 | 全（メンバー） | DES-062 | REQ-047、REQ-051 |
| 59 | POST | `/csv-imports` | CSV のアップロードと検査 | A | DES-063 | REQ-048、REQ-049 |
| 60 | GET | `/csv-imports/{id}` | 検査結果・確認内容の取得 | A（本人） | DES-063 | REQ-048、REQ-050 |
| 61 | PUT | `/csv-imports/{id}/assignee-mapping` | 担当者名の対応付け | A（本人） | DES-063 | REQ-050 |
| 62 | POST | `/csv-imports/{id}/commit` | 取り込みの確定（全件か0件） | A（本人） | DES-063 | REQ-049、REQ-052 |
| 63 | DELETE | `/csv-imports/{id}` | 取り込みの破棄 | A（本人） | DES-063 | REQ-048 |
| 64 | POST | `/auth/reauth` | 重要な管理操作の前の再認証（TOTP の再入力。v0.3） | A（`ok`） | DES-054 | REQ-059、SEC-007 |
| 65 | PUT | `/settings/statuses` | 状態の一括保存（全件を表示順に。1トランザクション。v0.9、RV2-002） | A | DES-059 | REQ-017、NFR-014 |
| 66 | PUT | `/settings/categories` | 区分の一括保存（同上。v0.9、RV2-002） | A | DES-059 | REQ-020、NFR-014 |

**分類別の本数**（v0.9：設定が 12 になり合計 66。v0.8 までのこの行は「認証 7・合計 63」と書いていたが、#64 を数え落としていたため直した）：認証 8、ユーザー 10、プロジェクト・メンバー・工程 14、タスク（登録・編集・移動・削除・詳細）5、一覧とビュー 4（`GET /tasks`・かんばん・ガント・ダッシュボード）、変更履歴 2、設定 12、お知らせ 4（うち表示用の公開 1）、変更確認 1、CSV 出力 1、CSV 取り込み 5（合計 66）。

- `GET /tasks/export` は `GET /tasks/{id}` と衝突しない（Fastify は静的なパスを優先する。`export` は UUID ではないため）。
- 画面からの推定：SCR-04＝4、SCR-02・03＝5〜7、SCR-05＝43、SCR-06＝33・58、SCR-07＝41・37、SCR-08＝42・36、SCR-09＝34〜39、SCR-10＝19・20、SCR-11＝21〜32、SCR-12＝40、SCR-13＝59〜63、SCR-14＝9〜18、SCR-15＝44・53・65・66（v0.9。状態・区分タブの［変更を保存］は #65・#66。#45〜#52 は API として残るが、SCR-15 は使わない）、SCR-16＝54〜56、全画面共通のお知らせ＝8、自動反映＝57。

## 4. エンドポイント詳細

以降、各 API の「権限」は2.8、「エラー」は2.6のコード。**共通で起こるもの**（401 `UNAUTHENTICATED`、403 の状態別・`CSRF_TOKEN_INVALID`・`FORBIDDEN`、429、500、503）は個別に再掲しない。`code` が付くものだけ書く。

### 4.1 認証（DES-054）

状態遷移は2.7。パスワードの規則・ハッシュ・ロックの計数はデータ編 2.2.3・2.12(8)。監査ログ（NFR-012）は括弧で `action` を示す。

#### 1. POST /auth/login
- 権限：公。CSRF トークンは不要（Origin を検査）。
- リクエスト：`{ "loginId": "string", "password": "string" }`（`loginId` は小文字化・前後の空白除去。パスワードは NFKC 正規化して検証）。
- レスポンス（200）：`Session` ＋ `Set-Cookie: __Host-sid=…`（新しいセッション）。

```ts
type Session = {
  user: { id: string; loginId: string; displayName: string; role: 'admin'|'member'|'viewer' };
  state: 'ok'|'mfa_verification_required'|'password_change_required'|'mfa_enrollment_required';
  csrfToken: string;
  idleTimeoutSeconds: 3600;            // 無操作の失効（NFR-009）
  idleExpiresAt: string;               // 無操作で失効する時刻（v0.2。画面の予告に使う。制限状態では15分の期限）
  absoluteExpiresAt: string;           // 絶対期限（作成から12時間）
  cursor: number;                      // 変更確認の起点（DES-061）
};
```
- エラー：400 `VALIDATION_FAILED`（`loginId`。**v0.21、BUG-011・RVF-086**：空＝`REQUIRED`、1,024 超＝`TOO_LONG`、途中の制御文字〔C0・DEL・C1・LF。前後の空白・タブ・改行は先に除くので対象外〕＝`INVALID_FORMAT`）、401 `LOGIN_FAILED`・`ACCOUNT_LOCKED`・`INITIAL_PASSWORD_EXPIRED`、429。
  - ログインの `loginId` は、ID の有無を推測させないため **形式（文字の種類）を検査しない**（前後の空白の除去と長さだけ）。**例外として途中の制御文字だけは 400 で断る**（NUL が DB で 500 になっていたため。BUG-011）。記号・全角・書式文字などは従来どおり照合に回し `LOGIN_FAILED` になる。
  - 登録できる ID（`LOGIN_ID_PATTERN`：`[a-z0-9._@-]`）は制御文字を含まないので、この 400 は入力だけで決まり、利用者の有無で応答は変わらない。**この 400 から利用者を列挙することはできない**。
  - この 400 は **照合（Argon2）・試行の確保（`login_throttles`）・監査ログより前** で断る。失敗回数・ロックに数えず、本来の ID のロックにも触れない（ほかの形式違いの 400 と同じ）。接続元ごとの回数制限は検査の前に掛かる。
- 動作：①ID の有無・無効・パスワードの誤りを **同じ応答と同程度の時間** で返す（存在しない ID でもダミーのハッシュ計算）。②失敗は `login_throttles` に数え、5回目の失敗で15分ロック（以降は `ACCOUNT_LOCKED`。存在しない ID も同じ）。③パスワードが正しく、初期パスワードの72時間を過ぎていれば `INITIAL_PASSWORD_EXPIRED`（失敗回数には数えない）。④成功したら失敗回数を消し（**管理者は消さない。消すのは第二要素の確認〔#5〕・登録の完了〔#7〕の成功のとき**。v0.6、B-17。下の「ロックと失敗の数え方」）、古い Cookie のセッションは破棄して新しい ID を発行する。⑤管理者は第二要素の確認前のセッションとして発行され、`state` が `mfa_verification_required`（登録済み）か `mfa_enrollment_required`／`password_change_required` になる。（`auth.login`）
- 関連：REQ-001、REQ-058、REQ-059、NFR-008、NFR-009。

#### 2. POST /auth/logout
- 権限：全（どの状態でも）。レスポンス：204（Cookie を削除）。セッションがなくても 204。（`auth.logout`）
- 関連：REQ-002。ログアウト後の「戻る」は、`no-store` と401によりデータを表示しない。

#### 3. GET /auth/session
- 権限：全（どの状態でも）。レスポンス：200 `Session`（現在の状態を DB から判定して返す）。未ログインは 401。画面は起動時（ページの読み込み・再読み込み、ログイン画面以外の URL を直接開いたとき）に呼んで、遷移先（SCR-02〜05）を決める。**タブの復帰・焦点の戻りでは呼ばない**（呼ぶと何も操作しなくても無操作の判定が延びるため。v0.5、RV0-013。復帰時の状態の確認は `GET /sync` の 401・403 で行う）。**操作に数える**ため、ログイン期限の予告の［続ける］でも呼ぶ（`last_activity_at` を必ず更新し、60秒の間引きをしない。v0.2）。
- 関連：REQ-006、REQ-059。

#### 4. POST /auth/password
- 権限：全（`password_change_required` または `ok`）。
- リクエスト：`{ "currentPassword": "string", "newPassword": "string" }`。
- レスポンス（200）：`Session`（**新しいセッション ID を発行**して `Set-Cookie`。`must_change_password` と期限を解除）。**同じ利用者の他のセッションはすべて削除**（ADR-003）。
- エラー：400 `VALIDATION_FAILED`（`errors[].code` は `PASSWORD_*`。長さ・英字と数字・ログイン ID と同じ・現在と同じ・よく使われる・漏えい済み）、400 `CURRENT_PASSWORD_INCORRECT`（ログインの失敗回数に数える）。
- 動作：漏えい照会が失敗・2秒超のときは同梱の一覧だけで判定して認め、警告ログを残す（ADR-003）。（`auth.password.change`、失敗も記録）
- 設定（v0.7、C-09・Q-06 の決定。ADR-003）：漏えい照会は **stg・本番から許可**（`PWNED_PASSWORDS_ENABLED=true`）。本番は `PWNED_PASSWORDS_ENABLED` を明示しないと起動せず、`PWNED_PASSWORDS_URL` は `https:` だけ（SEC-055 ①②。実装済みの起動時の検査を設計として確定）。dev・自動試験は `false`。~~よく使われるパスワードの一覧は約10万件（SecLists 案。ライセンス・パスは要確認）を `COMMON_PASSWORDS_FILE` か同梱で読む（stg の前に入手。データ編 2.12 (8)）。~~ → **v0.20（発注者の決定（2026-11-21）。SEC-054）：よく使われるパスワードの一覧はアプリに内蔵の921件**。`COMMON_PASSWORDS_FILE` は任意の追加で同梱しない。照会の失敗中に定番の語が通りうることは受け入れ（ADR-003、データ編 2.12 (8)）。#10・#15 の初期パスワードの検査も同じ設定に従う。
- 関連：REQ-006、NFR-008。受入基準「新しいパスワードが初期パスワードと同じなら設定できない」＝`PASSWORD_SAME_AS_CURRENT`。

#### 5. POST /auth/mfa/verify
- 権限：A（`mfa_verification_required`）。担当者・閲覧者が呼ぶと 403 `FORBIDDEN`。
- リクエスト：`{ "code": "123456" }`（6桁）。
- レスポンス（200）：`Session`（新しいセッション ID を発行し、`mfa_verified_at` を記録）。
- エラー：401 `MFA_CODE_INVALID`（誤り・同じか古い区間の再利用。**失敗回数に数える**）、401 `ACCOUNT_LOCKED`（5回目の失敗でロックし、このセッションは削除）。
- 動作：前後1区間（±30秒）を許容。受理した区間番号を `totp_last_step` に **条件付き更新**（`WHERE totp_last_step IS NULL OR totp_last_step < :step`）で記録し、0行なら再利用として拒否（同時の二重送信にも有効）。（`auth.mfa.verify`）
- 関連：REQ-059、NFR-008。

#### 6. POST /auth/mfa/enroll
- 権限：A（`mfa_enrollment_required`）。リクエスト（v0.3、SEC-001）：`{ "enrollmentCode": "string" }`（**必須**。初期パスワードとは別の経路で受け取った一回限りの登録コード。前後の空白・ハイフンは無視し、大文字小文字を区別しない）。
- 登録コードの確認：`users.mfa_enroll_code_hash` と HMAC を定数時間で比べる。**v0.18（SEC-107。発注者の決定〔2026-11-19〕）：保存値の形で方式を見分け、両方に対応する**：32バイトなら HMAC 方式（アプリが発行したコード。鍵 `ENROLL_CODE_HMAC_KEY`）、33バイトで先頭が `0x01` なら SHA-256 方式（運用 CLI が発行したコード。鍵を使わない。先頭の1バイトを除いた32バイトと、正規化したコードの SHA-256 を比べる）、それ以外の形は常に不一致（`MFA_ENROLLMENT_CODE_INVALID`）。どちらも定数時間で比べ、正規化（前後の空白・ハイフンを無視、大文字小文字を区別しない）も同じ。入力の上限は64文字のまま（運用 CLI のコードは26文字＋ハイフン6個＝32文字。データ編 2.2.1）。**v0.19（RV7-014）：登録コードは「16文字（アプリが発行）または26文字（運用 CLI が発行。表示はハイフン付き）」**（正規化の後の長さ）。長さの定数（16・26）は `packages/shared` に置き、API・画面（SCR-03。画面編 7.3）・CLI が同じ定数を使う。長さが違う値は照合しても常に不一致になる（401 `MFA_ENROLLMENT_CODE_INVALID`。失敗回数に数える）。誤りは 401 `MFA_ENROLLMENT_CODE_INVALID`（**ログインの失敗回数に数える**。5回でロックし、このセッションを削除）。コードがない・期限切れは 401 `MFA_ENROLLMENT_CODE_EXPIRED`（画面は「他の管理者に登録コードの発行を依頼してください」）。正しければ秘密を発行する（コードはまだ消さない。確認 #7 の成功で消す）。
- レスポンス（200）：`{ "otpauthUri": "otpauth://totp/…?secret=…&issuer=…&algorithm=SHA1&digits=6&period=30", "secret": "BASE32…", "issuer": "工程管理システム", "accountName": "<loginId>" }`（画面が QR コードを描き、読み取れない場合の手入力用に `secret` も表示）。`Cache-Control: no-store`。
- エラー：409 `MFA_ALREADY_ENROLLED`。
- 動作：秘密（160 bit の乱数）を AES-256-GCM で暗号化して `totp_secret_enc` に保存（登録の途中。`totp_enrolled_at` は NULL のまま）。再度呼ぶと新しい秘密に置き換える。秘密・URI はログに出さない。
- 関連：REQ-059。

#### 7. POST /auth/mfa/enroll/confirm
- 権限：A（`mfa_enrollment_required`）。リクエスト：`{ "code": "123456" }`。
- レスポンス（200）：`Session`（新しいセッション ID。`totp_enrolled_at`・`mfa_verified_at`・`reauth_at`・`totp_last_step` を設定し、**登録コードの列を NULL に戻す**＝一回限り）。他の全管理者への通知として `security.admin_event`（`mfa_enrolled`）を記録する（v0.3、SEC-001）。
- エラー：401 `MFA_CODE_INVALID`・`ACCOUNT_LOCKED`（失敗回数に数える）、409 `MFA_ENROLLMENT_NOT_STARTED`。（`auth.mfa.enroll`、失敗も記録）
- 関連：REQ-059。

#### 64. POST /auth/reauth（v0.3 で追加、SEC-007）
- 権限：A（`ok`）。担当者・閲覧者は 403 `FORBIDDEN`。リクエスト：`{ "code": "123456" }`（TOTP）。
- レスポンス：200 `{ "reauthExpiresAt": "…" }`（`sessions.reauth_at = now()`。5分間有効）。セッション ID は変えない。
- エラー：401 `MFA_CODE_INVALID`（失敗回数に数える。同じ区間の再利用も拒否）、401 `ACCOUNT_LOCKED`（5回目でロックし、このセッションを削除）。（`auth.reauth`、失敗も記録）
- 対象の操作：#10（管理者権限のユーザーの登録）、#12（権限の変更）、**#13（無効化）・#14（再有効化）は対象が管理者のときだけ**（v0.7、C-26・SEC-056）、#15、#16、#17、#62。これらは `reauth_at` が5分以内でなければ 403 `REAUTH_REQUIRED`。ログイン時の第二要素の確認・登録の直後の5分間は再入力を求めない。
- 要件にない操作の追加のため、発注者に確認する（`設計整合性チェック.md` C-22。推奨は追加）。→ C-22 は発注者が採用（2026-11-14）。#13・#14 への拡大は C-26 で PMO が発注者の一任により決定（2026-11-15）。

#### 1. POST /auth/login の補足（v0.3）
- 制作で対応：SEC-015（すべての分岐〔存在しない ID・無効・ロック中・再ハッシュあり〕で Argon2 を1回だけ行い、再ハッシュの DB 更新は応答の後。応答時間の分布を結合試験で比べる）、SEC-003（Argon2 の同時実行の上限）。

#### ロックと失敗の数え方（#1・#4・#5・#6・#7・#64 に共通。v0.6、B-17・SEC-053）
DB の規則はデータ編 2.2.3（J-13・J-14）、方式の判断は ADR-011。

| 項目 | 決定 |
|------|------|
| 数える単位 | 入力されたログイン ID（セッションのある要求はその利用者のログイン ID）の HMAC ごとに1行（ADR-003）。パスワード（#1・#4 の現在のパスワード）・TOTP（#5・#7・#64）・登録コード（#6）の誤りを同じ行に数える |
| 同時の要求（SEC-053） | **同時の要求を含めて、ロックの期間外に照合されるのは連続5回まで**。照合の前に試行を数える（予約）か、キーごとに「ロックの確認 → 照合 → 記録」を直列にする。5回目の失敗の確定で15分ロックし、以後の照合はしない（`ACCOUNT_LOCKED`） |
| 成功の確定 | 成功を確定するトランザクションの中でロックを確かめ直し（`FOR UPDATE`）、ロック中なら成功にしない（`ACCOUNT_LOCKED`。セッションの発行・状態の前進・`totp_last_step`・`reauth_at` の更新を戻す） |
| 成功で回数を消す時（B-17） | 担当者・閲覧者：#1・#4 の成功。**管理者：#5・#7 の成功だけ**（#1・#4・#64 の成功では消さない）。予約の方式で、消さない成功のときは予約した1を戻す |
| 接続元に頼らない制限（SEC-053④） | #5・#6・#7・#64 は利用者ごとに同時1件・1分あたり5件（2.1）。**ECS のタスクごとのメモリで数える補助の制限で、上限は上の「同時の要求」の DB の確保が保証する**（v0.8、SEC-066） |
| 採用した方式（v0.8、実装メモ B-29・B-37） | **予約**（照合の前に1文の UPSERT で試行を確保。失敗＋照合中が5件あれば、その場でロックして断る）。照合が済んだ試行（`verified`）は、明示した「数えない結果」（初期パスワードの期限切れ・規則違反の新パスワード・登録コードの消失）と、成功のトランザクションの中の返却だけで戻す。照合の後の例外では戻さない（SEC-065） |
| 5回目の失敗の応答 | セッションのある要求（#4〜#7・#64）は、このセッションを削除し Cookie も消して 401 `ACCOUNT_LOCKED`（本文に `retryAfterSeconds`、ヘッダーに `Retry-After`）。画面は SCR-01 へ移す（2.7） |
| 運用への影響（運用手順書へ） | 管理者の誤りは第二要素の成功まで積み重なる（パスワードを4回誤った後に確認コードを1回誤るとロック）。行は最後の失敗から24時間で定期削除（データ編 2.11）。ロックは15分で解けるほか、他の管理者のパスワード再設定（#15）で解除できる。**ログイン ID を知る者が5回誤れば、その管理者を15分締め出せる**（ログイン・再認証・パスワード変更）。分析と対策の案は ADR-011 |
- 試験：誤ったコード・パスワードを20件同時に送っても照合は5件以下で、ロック後の正しい値は拒否されること（#1・#5・#64）。管理者の「ログイン → 4回誤る → ログインし直す → 1回誤る」でロックされること（B-17）。

### 4.2 ユーザー管理（DES-055）

```ts
type User = {
  id; loginId; displayName; role: 'admin'|'member'|'viewer';
  isActive: boolean; mustChangePassword: boolean; initialPasswordExpiresAt: string|null;
  mfaEnrolled: boolean; anonymizedAt: string|null;
  createdAt; updatedAt; version: number;
};   // パスワードのハッシュ・TOTP の秘密は一切含めない（NFR-019）
```

| # | API | リクエスト | レスポンス | エラー・動作 | 関連 |
|---|-----|-----------|-----------|------------|------|
| 9 | `GET /users` | なし（最大50件。ページングなし） | `{ items: User[] }`（登録順） | A のみ | REQ-003 |
| 10 | `POST /users` | `{ loginId, displayName, role, initialPassword }` | 201 `User`（`mustChangePassword: true`、期限＝72時間後）。パスワードは応答・ログに出さない。**`role = admin` のときは応答に `enrollmentCode`（登録コード、24時間で失効）を1度だけ含め、再認証（#64）を必須にする**（v0.3、SEC-001・SEC-007）。`security.admin_event`（`admin_created`） | 400 `VALIDATION_FAILED`（ID 形式、表示名、`PASSWORD_*`）、409 `DUPLICATE_VALUE`（`loginId`・`displayName`）。自己登録の入口はない（この API は A のみ）。（`user.create`） | REQ-003、REQ-058、NFR-008 |
| 11 | `GET /users/{id}` | | `User` | 404 | REQ-003 |
| 12 | `PATCH /users/{id}` | `{ version, displayName?, role? }` | `User` | 403 `SELF_OPERATION_NOT_ALLOWED`（自分の権限は変えられない。表示名は自分でも可）、409 `VERSION_CONFLICT`・`DUPLICATE_VALUE`・`USER_ANONYMIZED`。**権限を変えたら対象のセッションをすべて削除**。**昇格・降格のどちらでも、対象の `totp_*` と登録コードの列を消す**（v0.6、B-18。降格して再び昇格した利用者が古い第二要素のまま使えないように。昇格では必ず新しい登録コードを経由させる）。管理者にした利用者は次の要求から第二要素の登録が必要。**`role` を変える要求は再認証（#64）が必須。管理者に変えたときは応答に `enrollmentCode` を1度だけ含める**（v0.3、SEC-001・SEC-007）。（`user.update`、権限変更は前後を記録。管理者への昇格は `security.admin_event`） | REQ-003、REQ-005、REQ-059 |
| 13 | `POST /users/{id}/deactivate` | `{ version }` | `User`（`isActive: false`） | 403 `SELF_OPERATION_NOT_ALLOWED`、409 `USER_ANONYMIZED`（v0.8 で記載。実装 B-25⑤）。対象のセッションをすべて削除。既存タスクの担当者欄・履歴には表示名が残り、新規の選択肢（18・25）には出ない。**対象が管理者のときは再認証（#64）が必須（403 `REAUTH_REQUIRED`）で、成功したら `security.admin_event`（`admin_deactivated`）を記録**（v0.7、C-26・SEC-056）。（`user.deactivate`） | REQ-004 |
| 14 | `POST /users/{id}/activate` | `{ version }` | `User` | 409 `USER_ANONYMIZED`。**対象が管理者のときは再認証（#64）が必須（403 `REAUTH_REQUIRED`）で、成功したら `security.admin_event`（`admin_reactivated`）を記録**（v0.7、C-26・SEC-056。再有効化された管理者は、無効化の前のパスワードと第二要素のままログインできるため）。（`user.activate`） | REQ-004 |
| 15 | `POST /users/{id}/password-reset` | `{ version, initialPassword }` | `User`（`mustChangePassword: true`、期限＝72時間後） | 400 `PASSWORD_*`、403 `SELF_OPERATION_NOT_ALLOWED`（自分は `/auth/password`）、409 `USER_ANONYMIZED`。対象のセッションをすべて削除し、`login_throttles` を消す（ロック解除）。**再認証（#64）が必須**。対象が管理者なら `security.admin_event`（`admin_password_reset`）（v0.3）。（`auth.password.reset`） | REQ-006、REQ-058 |
| 16 | `POST /users/{id}/mfa-reset` | `{ version }` | `User`（`mfaEnrolled: false`） | **403 `SELF_OPERATION_NOT_ALLOWED`（自分自身は不可）**。`totp_*` を消し、対象のセッションをすべて削除。次回ログインで登録し直す。未登録でも成功（冪等）。**再認証（#64）が必須。応答に新しい `enrollmentCode`（24時間）を1度だけ含める**（登録コードの期限が切れたときの発行し直しもこの操作で行う。v0.3、SEC-001・SEC-007）。`security.admin_event`（`mfa_reset`）。（`auth.mfa.reset`、`auth.mfa.enroll_code.issue`） | REQ-060 |
| 17 | `POST /users/{id}/anonymize` | `{ version }` | `User`（表示名・ログイン ID が置き換わる） | 409 `USER_ACTIVE`（先に無効化が必要）、409 `USER_ANONYMIZED`（済み）。元に戻せない。データ編 2.4 の操作を1トランザクションで行う。**再認証（#64）が必須**（v0.3）。（`user.anonymize`） | NFR-020 |
| 18 | `GET /users/directory` | なし | `{ items: [{ id, displayName, isActive }] }`（表示名順） | **A は全員、M・V は自分がメンバーのプロジェクトの共通のメンバー（と自分）だけ**。無効な利用者も含む（既存タスクの絞り込みのため）。新規の担当者の選択肢は 25 を使う | REQ-010、REQ-022 |

- 管理者が常に1名以上残ることは「自分自身への操作の禁止」（データ編 J-4）で保たれる。**v0.6（RV1-007）：加えて、#10・#12〜#17 の書き込みのトランザクション（直列化のロックの中）の最初で実行者の行を読み直し、有効な管理者（`role = 'admin'`・有効・匿名化されていない）でなければ 403 `FORBIDDEN` にする**（ガードの判定はトランザクションの前のため、管理者2人が互いを同時に降格・無効化すると、両方が通って0人になりうる。直列化により後の側が拒否される）。共通部品（例：`assertActorStillAdmin(tx, auth)`）で行う。
- **再認証の対象**：#10（管理者の登録）、#12（`role` を変える要求）、**#13（無効化）・#14（再有効化）の対象が管理者のとき**、#15、#16、#17。表示名だけの #12、担当者・閲覧者が対象の #13・#14 は対象外。**v0.7（2026-11-15）：#13・#14 を加えた**（C-26・SEC-056 の案 B。PMO が発注者の一任により決定。`設計整合性チェック.md` 13章）。実装メモ W1-13 の列挙もこれに合わせる（frontend・backend の差し戻しの対応）。実装は既存の `requireReauth`・`writeAdminEvent` を流用し、対象の `role` は書き込みのトランザクションの中で読み直した値で判定する（RV1-007 の読み直しと同じ場所）。#13 は対象のセッションを削除するため、再有効化（#14）の後、対象は改めてパスワードと第二要素でログインする。
- **画面への注記（v0.6、RV1-005）**：この節の API はすべてセッションのある要求で、401 `ACCOUNT_LOCKED`（再認証 #64 の5回目の誤りなど）・`INITIAL_PASSWORD_EXPIRED`・`UNAUTHENTICATED` はいずれも、画面はセッションの終了として SCR-01 へ移す（2.7。画面編 4.2・5.13）。設計の変更ではなく、既存の「失効（401）→ SCR-01」の明確化。
- **登録コード（v0.3、SEC-001）**：`enrollmentCode` は英数字16文字（紛らわしい文字を除く）。DB には HMAC だけを保存し、応答の後は二度と表示できない。応答には `Cache-Control: no-store`。ログ・監査ログに出さない（伏せる項目に `enrollmentCode` を加える。SEC-019）。`User` に `mfaEnrollCodeExpiresAt`（発行中の期限。なければ null）を加え、ユーザー管理の画面で「登録コードの期限切れ」を示す。**v0.18（SEC-107）**：この節の API が発行するコードは HMAC 方式のまま。運用 CLI（`ops_reset_mfa()`・bootstrap）が発行するコードだけが128ビット以上・SHA-256 方式（#6・データ編 2.2.1）。
- **他の全管理者への通知（v0.3、SEC-001）**：`security.admin_event`（`admin_created`・`admin_promoted`・`mfa_enrolled`・`mfa_reset`・`admin_password_reset`、**v0.7 で `admin_deactivated`・`admin_reactivated` を追加**〔C-26〕）は、`GET /views/dashboard` の `securityEvents`（管理者だけ）に7日間出し、構造化ログ（CloudWatch Logs）のメトリクスフィルター → CloudWatch のアラーム → Amazon SNS で運用担当者と全管理者へメールする（v0.4、ADR-007。本文は定型で、登録コード・パスワードを含めない。SEC-027。制作で対応：SEC-006 の他のアラートと合わせて）。**v0.18（RV6-011。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-19〕）：メールはアラームの状態の変化（OK → ALARM）ごとに送るため、続けて起きた事象はまとめて1回のメールになる。これを受け入れる**（個々の事象はダッシュボードの `securityEvents` に全件出る。ADR-007）。
- 最初の管理者は API でなく CLI で作る（データ編 2.5）。

### 4.3 プロジェクト・メンバー・工程（DES-056）

| # | API | リクエスト | レスポンス | エラー・動作 | 関連 |
|---|-----|-----------|-----------|------------|------|
| 19 | `GET /projects` | `includeArchived`（既定 false） | `{ items: (Project & { memberCount: number; taskCount: number; progressPercent: number|null })[], cursor }`（名前順。M・V はメンバーのものだけ。件数・進捗率は削除済みを除き、進捗率はダッシュボードと同じ計算。v0.2、整合性チェック D-09） | REQ-008：既定ではアーカイブを除く | REQ-007〜009 |
| 20 | `POST /projects` | `{ name, categoryId, description?, startDate?, endDate? }` | 201 `Project` | 400（名前100字、`DATE_ORDER`、区分が削除済み `INVALID_REFERENCE`）、409 `DUPLICATE_VALUE`（アーカイブ済みを含め名前は一意）。作成した管理者は自動ではメンバーにならない（管理者は全プロジェクトを参照できる）。（`project.create`） | REQ-007 |
| 21 | `GET /projects/{id}` | | `Project` | 404（メンバーでない） | REQ-007 |
| 22 | `PATCH /projects/{id}` | `{ version, name?, categoryId?, description?, startDate?, endDate? }` | `Project` | 400、409 `VERSION_CONFLICT`・`DUPLICATE_VALUE`・`PROJECT_ARCHIVED`。（`project.update`。v0.9、SEC-074） | REQ-007、NFR-012 |
| 23 | `POST /projects/{id}/archive` | `{ version }` | `Project`（`isArchived: true`） | 409 `VERSION_CONFLICT`、409 `PROJECT_ARCHIVED`（すでにアーカイブ中。v0.8、B-41）。（`project.archive`） | REQ-008 |
| 24 | `POST /projects/{id}/restore` | `{ version }` | `Project` | 409 `VERSION_CONFLICT`。アーカイブ中でないプロジェクトには変更なしの 200（版を進めない。v0.8、B-41）。（`project.restore`） | REQ-008 |
| 25 | `GET /projects/{id}/members` | なし | `{ items: [{ user: { id, displayName, isActive }, role?: string, addedAt }] }`（有効なメンバーのみ。`role` は A だけに返す）。担当者・実担当者の選択肢には `isActive` が true の人だけを使う。**v0.8（B-40①）：「有効なメンバー」＝除外されていない所属（`project_members.deleted_at IS NULL`）。利用者が無効・匿名化済みでも載り、`user.isActive` で示す**（画面は表示名の後ろに「（無効なユーザー）」。画面編 7.11）。並びは表示名順（`Intl.Collator('ja')`。B-14） | 404 | REQ-009、REQ-010 |
| 26 | `POST /projects/{id}/members` | `{ userId }` | 201（新しく追加）または 200（すでにメンバー）`{ user, addedAt }`（冪等） | 400 `VALIDATION_FAILED`：`errors[]` の `userId` に `INVALID_REFERENCE`（存在しない）・`USER_INACTIVE`（無効・匿名化済み）・`INVALID_FORMAT`（UUID でない）。409 `PROJECT_ARCHIVED`。再追加は除外済みの行を戻す（`addedAt` は戻した日時、201）。すでにメンバーなら 200（変更・記録なし）。**v0.8（B-39。PMO の決定）：匿名化済みも 400 `USER_INACTIVE` で、409 `USER_ANONYMIZED` は使わない**（2.6）。（`project.member.add`） | REQ-009 |
| 27 | `DELETE /projects/{id}/members/{userId}` | なし | 204（メンバーでなければ 404。冪等とせず、画面は 404 を成功として扱ってよい） | 409 `PROJECT_ARCHIVED`。**除外してもタスクの担当者の値は変えない**（既存の値は保つ）。（`project.member.remove`） | REQ-009 |
| 28 | `GET /projects/{id}/processes` | なし | `{ items: ProcessListItem[] }`（2.2。`Process & { taskCount: number }`）（`sortOrder` 順。削除済みを除く）。**v0.8（W2-4。PMO の決定）：`taskCount`＝その工程に所属する、削除されていないタスクの件数**（`PROCESS_HAS_TASKS` の件数と同じ数え方。アーカイブ中のプロジェクトでも数える）。画面 SCR-11 の「タスク N件」に使う。メンバーはそのプロジェクトのタスクを参照できるため、件数を全ロールに返してよい。集計は1回のクエリ（`GROUP BY process_id`）。**実装は後のラウンド**（backend-developer） | 404 | REQ-013 |
| 29 | `POST /projects/{id}/processes` | `{ name }`（100字） | 201 `Process`（末尾に追加） | 409 `DUPLICATE_VALUE`・`PROJECT_ARCHIVED`。**親の工程を指定する項目はない**（工程の下に工程は作れない。REQ-013） | REQ-013 |
| 30 | `PUT /projects/{id}/processes/order` | `{ items: [{ id, version }] }`（現在の全工程を新しい順に） | `{ items: Process[] }`（`taskCount` は含めない。並べ替えで件数は変わらないため、画面は手元の件数を ID で引き継ぐ） | 400 `ORDER_MISMATCH`（全件・重複なしでない）、409 `VERSION_CONFLICT`。変わった行だけ版番号を上げる。規則は 2.1「並べ替え」 | REQ-013 |
| 31 | `PATCH /processes/{id}` | `{ version, name }` | `Process` | 409 `VERSION_CONFLICT`・`DUPLICATE_VALUE`・`PROJECT_ARCHIVED`。変更は変更履歴に記録（REQ-044。`entity_type = process`） | REQ-013、REQ-044 |
| 32 | `DELETE /processes/{id}?version=&moveTasksToNone=` | クエリ：`version`（必須）、`moveTasksToNone`（既定 false） | 204 | 409 `PROCESS_HAS_TASKS`（`taskCount`。画面が「工程なしに移す／やめる」を選ばせ、移す場合は `moveTasksToNone=true` で再実行）。`true` なら所属タスクを工程なしにして削除（所属タスクごとの履歴、同一トランザクション。データ編 2.12(7)）、409 `VERSION_CONFLICT`・`PROJECT_ARCHIVED` | REQ-013、REQ-044 |

**4.3 の補足（v0.8、実装メモ B-40・B-41・B-49）**

- #19：`memberCount`・`taskCount`・`progressPercent` は集計クエリで求める（削除済みのタスクを除く。進捗率は所属タスクの単純平均を四捨五入、0件は `null`）。並びは名前順（`Intl.Collator('ja')`。B-14）。ページングはなく、画面は1回で全件を取って並べ替える（画面編 7.10）。`cursor` は一覧を読む前の `current_change_no()`。
- #21：担当者・閲覧者は、メンバーであればアーカイブ中のプロジェクトも読める（読み取り専用）。メンバーから除外されると 404。
- #22：**v0.9（SEC-074。PMO の決定）：プロジェクトの編集は監査ログ `project.update` に記録する**（v0.8 の「記録しない」を改めた）（`target_type = project`、`target_id` はプロジェクトの ID）。`detail` には **変更した項目ごとに前後の値** を入れる：`name`（文字列）、`categoryId`（区分の ID）、`startDate`・`endDate`（`yyyy-mm-dd`。未入力は `null`）。**説明（`description`）は本文を入れず、前後それぞれの長さ（文字数）と SHA-256（16進。未入力は `null`）だけ**を入れる。変更なしの `PATCH`（2.1）は記録しない（B-41 のまま）。監査ログは更新と同じトランザクションで書く（データ編 2.11）。
- 数の上限（v0.9、SEC-076）：1プロジェクトの工程の数に上限はない（#29 は件数で拒否しない）。並べ替え（#30）の `items` は 1,000 件まで（2.1「並べ替え」）。
- #32：`moveTasksToNone=true` で移すのは削除されていないタスクだけ。削除済みのタスクは工程の参照を残したまま触れない（工程は論理削除なので外部キーは保たれる）。移したタスクは `version + 1`・`updated_by`＝実行者・工程なしで、履歴はタスクごとに1行（工程の削除と同じ `batch_id`）。1文の CTE で行い、件数に比例する往復をロックの中でしない（データ編 2.12(7)）。

### 4.4 タスク（DES-057）

**入力（登録・編集で共通。共有の zod 定義。条件はデータ編 2.12(1)）**

| 項目 | 型 | 登録（POST） | 編集（PATCH） | 補足 |
|------|----|:-----------:|:------------:|------|
| `projectId` | uuid | 必須 | **指定不可**（`UNKNOWN_FIELD`） | プロジェクトは変更できない（P-6） |
| `name` | string(1〜100) | 必須 | 任意 | |
| `statusId` | uuid | 任意（省略＝先頭の状態） | 任意 | 有効な状態のみ |
| `processId` | uuid｜null | 任意 | 任意 | 同じプロジェクトの工程 |
| `plannedStartDate`・`plannedEndDate` | date｜null | 任意 | 任意 | ガントの日程変更（REQ-037）もこれ |
| `plannedHours`・`actualHours` | 10進文字列｜null | 任意 | 任意 | |
| `plannedAssigneeId`・`actualAssigneeId` | uuid｜null | 任意 | 任意 | メンバーから選ぶ |
| `actualStartAt`・`actualEndAt` | datetime｜null | 任意 | 任意 | |
| `progress` | integer(0〜100) | 任意（既定 0） | 任意 | |
| `memo` | string(≤2000)｜null | 任意 | 任意 | |
| `version` | integer | ― | **必須** | |

- **担当者の検査の順序（v0.12、SEC-084。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：`plannedAssigneeId`・`actualAssigneeId` は、値を変えるときだけ、**まずそのプロジェクトの有効なメンバーかを確かめる**。メンバーでなければ、利用者が存在するか・有効かにかかわらず `NOT_A_MEMBER`（存在しない ID も `NOT_A_MEMBER`）。メンバーで、無効・匿名化済みのときだけ `USER_INACTIVE`。担当者の項目では `INVALID_REFERENCE` を返さない（同じプロジェクトにいない利用者の在籍・有効の状態を、担当者・閲覧者に推測させないため。`GET /users/directory` が共通のメンバーだけに絞るのと同じ考え方）。データ編 2.12(1)。

#### 34. POST /tasks
- 権限：A・M（メンバー）。リクエスト：上表。
- レスポンス：201 `Task`（`Location: /api/v1/tasks/{id}`）。順序キーは移動先の列の **末尾**（REQ-029：見出しの追加ボタンからの登録は `statusId` に列の状態を入れて呼ぶ）。完了扱いの状態で登録しても進捗率は自動では100にならない（データ編 J-5）。
- エラー：400 `VALIDATION_FAILED`（REQ-014 の条件。`INVALID_REFERENCE`・`NOT_A_MEMBER`・`USER_INACTIVE` を含む）、403 `FORBIDDEN`（閲覧者）、404 `NOT_FOUND`（メンバーでないプロジェクト）、409 `PROJECT_ARCHIVED`。
- 動作：1トランザクションで、タスクの追加＋変更履歴（`create`）。（変更番号・版番号 1）
- 関連：REQ-010、REQ-014、REQ-016、REQ-029、REQ-044。

#### 35. GET /tasks/{id}
- 権限：全（メンバー）。レスポンス：200 `Task`。削除済み・参照できないものは 404。
- 関連：REQ-032、REQ-015。

#### 36. PATCH /tasks/{id}
- 権限：A・M（メンバー）。リクエスト：`version`＋変更する項目だけ。
- レスポンス：200 `Task`（新しい `version`）。
- エラー：400 `VALIDATION_FAILED`、403 `FORBIDDEN`（閲覧者）、404、409 `VERSION_CONFLICT`（REQ-054。**別の項目の変更でも、版が違えば反映しない**）・`PROJECT_ARCHIVED`。
- 削除済みのタスク（v0.12、B-63・B-70③）：参照できる範囲の削除済みのタスクへの `PATCH` は、404 でなく **409 `VERSION_CONFLICT`（`conflict.deleted = true`・`current = null`）**（2.1「削除済みへの操作」・#38・データ編 2.7(1) と同じ）。メンバーでない人には、削除済みでも 404（存在を知らせない）。`GET /tasks/{id}`（#35）の削除済みは 404 のまま。
- 動作（データ編 2.7(4)）：書き込みロック → 行を読む（**`FOR UPDATE` は付けない**。v0.13、B-64・PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕：すべての書き込みが直列化のロック〔データ編 2.7(3)〕の中で行われるため、行ロックは要らない。版の照合は条件付き更新で行う）→ 版の比較 → 検査 → 状態が **完了扱いの状態へ変わった** なら `progress = 100`（要求の `progress` に関わらず。REQ-019）→ 条件付き更新 → 変更のあった項目ごとに履歴を追加（REQ-044。完了扱いへの変更は状態と進捗率の2行）。値が何も変わらない要求は版番号を上げず 200 で現状を返す。ガントの棒のドラッグ（REQ-037）はこの API で日程だけを送る。状態の変更は担当者の範囲の判定（`NOT_A_MEMBER`）に影響しない。担当者は **値を変えるときだけ** メンバーであることを検査する。
- 関連：REQ-011、REQ-014、REQ-018、REQ-019、REQ-037、REQ-044、REQ-054、REQ-055、NFR-022。

#### 37. POST /tasks/{id}/move
- 権限：A・M（メンバー）。かんばんのドラッグ・◀▶（REQ-027・REQ-028）と列内の並べ替え（REQ-031）。
- リクエスト：`{ "version": 5, "statusId": "uuid", "beforeTaskId"?: "uuid", "afterTaskId"?: "uuid" }`。`afterTaskId`＝直前（その下）、`beforeTaskId`＝直後（その上）のカード。どちらもなければ移動先の列の末尾。◀▶は隣の状態の `statusId` を指定して呼ぶ（画面が状態の並び順を持つ）。
- レスポンス：200 `Task`。
- エラー：400 `VALIDATION_FAILED`（`statusId` が無効）、403、404、409 `VERSION_CONFLICT`（REQ-055：画面はカードを元に戻す。**削除済みのタスクは `conflict.deleted = true`・`current = null`**〔v0.12、B-63・B-70③。#36 と同じ。メンバーでない人には 404〕）・`POSITION_STALE`・`PROJECT_ARCHIVED`。
- 動作：状態が変われば `PATCH` と同じ規則（完了扱いなら進捗率100、履歴は状態〔と進捗率〕）。並び順だけの変更は **履歴に残さない**（Q-09 暫定）。順序キーの生成・振り直しは DES-065。前後のカードの版番号は変えない。動かしたカードの `version` は上がる。
- 前後の指定（v0.12、B-65・B-68・B-70④。データ編 2.9）：
  - 前後に指定できるのは、呼び出した人が参照できる範囲の・移動先の列にある・削除されていない・動かすカード以外のカードだけ。外れればすべて 409 `POSITION_STALE`（SEC-021）。
  - **両方を指定したとき**は、`afterTaskId` が `beforeTaskId` より前（`(sort_key, id)` の順）であることだけを求め、逆なら 409 `POSITION_STALE`。**2枚は全体の並びで隣り合っていなくてよい**（画面は見える範囲だけを出すため、画面で隣り合う2枚の間に、見えないカードがありうる）。このときは `afterTaskId` の直後（全体の並びで次のカードとの間）に入れる。見えないカードとの前後は保証しない（画面編 7.7.5）。
  - 挿入の位置（キーを作る前後のキー）は、全体の並びで決める（全員共通の順を保つため）。
- **「すでにその位置」の判定（v0.12、SEC-081。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：同じ列の中で、指定した位置にすでにあるときは、版を進めずに 200（変更なし）。この判定は **呼び出した人に見える範囲で** 行う：両方を指定したときは `after < 動かすカード < before`（`(sort_key, id)` の比較）なら変更なし。片方だけのときは、見える範囲で次（`afterTaskId` だけ）または前（`beforeTaskId` だけ）のカードが動かすカードかで決める。**どちらも指定しない（列の末尾へ）ときは、同じ列で、見える範囲で動かすカードより後にカードがなければ変更なし**（v0.13、PMO の決定、同日）。全体の並びの次のカード（見えないものを含む）で判定しない（版が上がるかどうかで、間に見えないカードがあるかを推測させないため）。
- **振り直し（v0.12、SEC-082 ③。PMO の決定〔同上〕）**：キーを作れないときの列全体の振り直し（データ編 2.9）は、**アーカイブ中のプロジェクトのタスクも含めて** その状態の列全体の `sort_key` を書き換えてよい。変わるのは `sort_key` と変更番号（`change_no`）だけで、業務の値・`version`・`updated_by`・`updated_at` は変えない。アーカイブ中は読み取り専用（REQ-008）の唯一の例外で、利用者の操作による書き込みではない。
- 関連：REQ-027、REQ-028、REQ-031、REQ-055、DES-065。
- 制作で対応：SEC-021（`beforeTaskId`・`afterTaskId` は利用者が参照できる範囲だけで探し、範囲外の ID は「その列にない」と同じ 409 `POSITION_STALE` にする。`NOT_FOUND` との違いで見えないタスクの存在を推測させない）。

#### 38. DELETE /tasks/{id}?version=
- 権限：**A のみ**（M・V は 403。U-12 暫定）。レスポンス：204。画面は確認ダイアログで同意した後に呼ぶ（REQ-012）。
- エラー：404、409 `VERSION_CONFLICT`（すでに削除済みを含む）・`PROJECT_ARCHIVED`。
- 動作：論理削除（`deleted_at`・`deleted_by`、変更番号）＋履歴（`delete`）を1トランザクション。以降、一覧・かんばん・ガント・CSV・集計に出ない。ポーリングで `deleted` として他の画面から消える。
- 関連：REQ-012、REQ-046。

### 4.5 一覧・かんばん・ガント・ダッシュボード（DES-058）

**共通の絞り込み（`GET /tasks`・`GET /views/kanban`・`GET /views/gantt`・`GET /tasks/export` が同じ定義を使う）**

共有の zod `TaskFilter` と、1つのクエリ組み立て関数 `buildTaskQuery(filter, sort, viewer)` を、4つの API が共用する（REQ-047：CSV 出力が一覧と同じ条件・並び・行数になることの担保。結合試験で ID の列の一致を確認）。

| パラメータ | 型 | 意味 |
|-----------|----|------|
| `projectId` | uuid（任意、**繰り返し可**。複数は OR、最大50。v0.2、整合性チェック D-06） | 省略＝参照できる全プロジェクト（REQ-025）。指定したものが1つでもメンバーでない場合は 404 |
| `includeArchived` | boolean（既定 false） | `false` のとき、**`projectId` を指定しなければ** アーカイブ中のプロジェクトのタスクを含めない（`projectId` を指定した場合はそのプロジェクトのタスクを返す） |
| `plannedAssigneeId` | uuid または `none`（任意、**繰り返し可**。最大50。v0.12、RV3-006） | 予定担当者での絞り込み（REQ-022・REQ-033）。`none`＝予定担当者が未設定。複数は OR（**未設定か、指定した ID のいずれか**。SQL は `(planned_assignee_id = ANY(:ids) OR planned_assignee_id IS NULL)` の形で、`none` がなければ `IS NULL` の側を付けない） |
| `actualAssigneeId` | uuid または `none`（同上） | 実担当者（`plannedAssigneeId` と同じ規則） |
| `mine` | boolean | `true`＝**予定担当者または実担当者が自分**のタスク（REQ-024）。上の2つと併用すれば AND |
| `statusId` | uuid（繰り返し可。最大10） | 状態（複数指定は OR）。**かんばん（#41）では受け付けない**（全列を返す。指定すれば未知のクエリとして 400 `VALIDATION_FAILED`〔`UNKNOWN_FIELD`〕。v0.12） |
| `due` | `overdue`｜`soon` | 期限切れ／期限間近（REQ-022・REQ-033）。判定はデータ編 2.12(3)。`today`・N はサーバーが決める |
| `plannedEndFrom`・`plannedEndTo` | date | 予定終了日の期間指定（REQ-022。どちらか片方でも可）。`due` と併用すれば AND |

- すべての条件は AND。論理削除済みは常に除く（データ編 2.8）。権限の範囲（管理者は全プロジェクト、M・V はメンバーのもの）は **条件より前に** 自動で付く。
- **担当者の絞り込みの値（v0.12、RV3-006。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：同じキーを繰り返して渡す（`?plannedAssigneeId=u1&plannedAssigneeId=none`。`projectId`・`statusId` と同じ。1件なら配列に直す）。値は UUID の形か小文字の `none` だけ（ほかは `INVALID_FORMAT`）、51件以上は `TOO_LONG`。指定した ID の利用者が存在しない・参照できる範囲のメンバーでなくても誤りにしない（該当のタスクが0件になるだけ。`projectId` と違い 404 にしない。利用者の存在を推測させないため。v0.13：PMO が確定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）。`GET /tasks`（#33）・`GET /views/kanban`（#41）・`GET /tasks/export`（#58）で同じ定義（`TaskFilter`・`buildTaskQuery`）を使い、ガント（#42）も共通の絞り込みとして受け付ける。v0.11 までの「uuid を1つ」から入力の検査を緩める変更なので、v1 の中で互換がある（2.4）。

#### 33. GET /tasks
- 権限：全（メンバーの範囲）。パラメータ：上の絞り込み＋`sort`（2.3）＋`limit`（既定 100・最大 1000）・`offset`。
- レスポンス（200）：

```json
{
  "items": [ /* TaskListItem（memo は含まない） */ ],
  "total": 1234, "limit": 1000, "offset": 0,
  "cursor": 1203,
  "today": "2026-11-14", "dueSoonDays": 3
}
```
- `total`＝条件に合う全件（`limit` に関わらず）。`today`＝サーバーが決めた日本時間の日付（REQ-040。端末の時計は使わない）。`cursor`＝変更確認の起点（DES-061）。
- 並び：既定は `no:asc`＝**登録順（`tasks.seq` の昇順）**。ほかの項目で並べたときの同順位も `seq` で決める（2.3。v0.14、RV4-005）。CSV 取り込み（#62）でまとめて登録した行も、取り込んだファイルの行の順に並ぶ（データ編 2.2.11）。
- エラー：400 `VALIDATION_FAILED`（`limit` が1000超など）、404（指定した `projectId` がメンバーでない）。
- 性能：NFR-001（1,000件 p95 2秒）。索引はデータ編 2.3。圧縮して返す。
- 関連：REQ-021〜025、REQ-033、REQ-040、NFR-001、NFR-004。

#### 41. GET /views/kanban
- 権限：全（メンバーの範囲）。パラメータ：共通の絞り込みから `statusId` を除いたもの。**`statusId`・`sort`・`limit`・`offset` は受け付けず、指定すれば未知のクエリとして 400 `VALIDATION_FAILED`（`UNKNOWN_FIELD`）**（v0.12。v0.11 の「使わない」「無視」を、実装〔`kanbanQuerySchema`、B-66〕どおりの拒否に揃えた。2.1「クエリの検査」）。
- レスポンス（200）：

```json
{
  "cursor": 1203, "today": "2026-11-14", "dueSoonDays": 3,
  "columns": [
    { "status": { "id": "…", "name": "未対応", "isDone": false, "sortOrder": 1 },
      "count": 41,
      "cards": [ { "id": "…", "version": 5, "project": { "id": "…", "name": "…", "isArchived": false },
                   "category": { "id": "…", "name": "新規開発" }, "name": "…",
                   "plannedEndDate": "2026-12-01",
                   "plannedAssignee": { "id": "…", "displayName": "…" }, "actualAssignee": null,
                   "plannedHours": "8.00", "actualHours": null, "hoursVariance": null,
                   "progress": 40 } ] }
  ]
}
```
- 状態の設定順に **全列**（0件の列を含む）。`count`＝絞り込み後の `cards` の数（REQ-026・REQ-033）。件数の上限は設けない（REQ-026）。`cards` の順は各列の `(sort_key, id)`（全員共通。DES-065）。カードの項目は REQ-030 の10項目＋`id`・`version`（移動に使う）＋`project.isArchived`（v0.13、PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕。アーカイブ中のカードに画面がドラッグ・◀▶を出さないため。2.2 と同じ意味。キーの追加で互換あり）。`status.sortOrder` から、画面が状態ごとの背景色を決める（REQ-034）。
- 性能：NFR-001（500枚 p95 2秒）。カード用の項目だけを返す。

#### 42. GET /views/gantt
- 権限：全（メンバーの範囲）。パラメータ：共通の絞り込み（`projectId` が主。省略＝参照できる全プロジェクト）。
- レスポンス（200）：

```json
{
  "cursor": 1203, "today": "2026-11-14", "dueSoonDays": 3,
  "processes": [ { "id": "…", "projectId": "…", "name": "設計", "sortOrder": 1 } ],
  "items": [ { "id": "…", "version": 5, "projectId": "…", "projectName": "…", "projectIsArchived": false,
               "processId": "…|null", "name": "…", "order": 17,
               "plannedStartDate": "2026-12-01|null", "plannedEndDate": "2026-12-05|null",
               "status": { "id": "…", "name": "…", "isDone": false }, "progress": 40,
               "plannedAssignee": { "id": "…", "displayName": "…" } } ]
}
```
- `items` の順：プロジェクト（名前の日本語の照合順、同名は ID）→ 工程の並び順（工程なしは各プロジェクトの末尾）→ 予定開始日（空は末尾）→ 予定終了日（空は末尾）→ **登録順（`tasks.seq`。v0.14、RV4-005）**。この並びは v0.15 で確定（RV4-015。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕。画面 7.8.2 も同じで、画面の実装をこれに合わせる）。
- **`order`（v0.16、SEC-095・実装メモ B-93。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕。v0.15 の `seq` を置き換え）**：各項目に、**応答に含まれるタスクの中での登録順の順位**（0始まりの整数。`tasks.seq` の昇順で採番。見えない範囲のタスクは数えないので、歯抜けにならない）を入れる。全体で共通の `seq` は返さない（2つの `seq` の差から、見えないプロジェクトで作られたタスクの数を推測できるため。SEC-095）。画面は「日付未設定」欄（予定終了日が空の行）を、プロジェクト → 工程 → `order` で並べ直すのに使う（画面編 7.8.3）。並べるのにだけ使い、表示しない。最初のリリースの前の変更のため互換の問題にならない（2.4）。開始日だけが空・両方空の分類（REQ-039）と期限切れの色（REQ-036）は画面が判定する（`items` の日付と `today`・`dueSoonDays`・`status.isDone`）。
- **`projectIsArchived`（v0.14、RV4-007。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：各項目に、応答の時点でそのタスクのプロジェクトがアーカイブ中かを入れる（項目が平らな形のため、2.2 の `project.isArchived` と同じ意味を `projectIsArchived` の名前で持つ）。画面はアーカイブ中の棒につまみ・ドラッグの手がかりを出さず、キーボード編集にも入れない（画面編 7.8.5）。そのために #19 を別に取らなくてよい。最後の判定はサーバー（409 `PROJECT_ARCHIVED`）。キーの追加なので互換あり（2.4）。
- **`processes`（v0.14、B-85 の記録）**：応答の `items` にタスクがあるプロジェクトの、有効な工程だけを返す（範囲の外・タスクのないプロジェクトの工程は読まない）。並びはプロジェクトの並び → 工程の並び順。画面は、配下にタスクのない工程の見出しを出さない（W4-13 ②）。
- 件数の上限：設けない（300件の想定。B-85 ④）。**件数が大きいとき（管理者が絞り込みなしで開くなど）に上限を設けるか警告を出すか（SEC-090 ③）は未決**。stg の前の性能確認（SEC-054 ①・SEC-088・SEC-090 ①）の結果を見て決める。上限が要る場合は、そのときに発注者が確認する（REQ-035〜039 との関係。v0.15、PMO の決定。`設計整合性チェック.md` 18.5 の 7）。
- 性能：NFR-001（300件 p95 2秒）。棒の描画に必要な項目だけ。

#### 43. GET /views/dashboard
- 権限：全（メンバーの範囲。**アーカイブ中のプロジェクトは除く**。REQ-008）。パラメータ：共通の絞り込みのうち `projectId`（繰り返し可）と `mine` だけ（画面のコンテキストバーに合わせる。v0.2、整合性チェック D-07）。他の絞り込みは受け付けない（400）。
- レスポンス（200）：

```json
{
  "cursor": 1203, "today": "2026-11-14", "dueSoonDays": 3,
  "overdue": { "count": 2, "items": [ { "id": "…", "project": { "id": "…", "name": "…" }, "name": "…",
               "plannedEndDate": "…", "status": { "id": "…", "name": "…", "isDone": false },
               "plannedAssignee": null, "actualAssignee": null } ] },
  "dueSoon": { "count": 3, "items": [ /* 同じ形 */ ] },
  "projects": [ { "id": "…", "name": "…", "category": { "id": "…", "name": "…" },
                  "taskCount": 2, "progressPercent": 40, "overdueCount": 1,
                  "statusCounts": [ { "statusId": "…", "statusName": "未対応", "count": 1 } ] } ]
}
```
- `overdue.count`＝`items` の長さ（REQ-041：件数＝一覧の行数。`items` は全件、予定終了日の昇順）。`progressPercent`＝削除済みを除く所属タスクの進捗率の単純平均（整数に四捨五入。0件は `null`＝画面で「—」。REQ-042・U-13）。`statusCounts` は有効なすべての状態を設定順に（0件を含む。合計＝`taskCount`）。`overdueCount`＝そのプロジェクトの期限切れの件数（v0.2、整合性チェック D-08）。`mine=true` のときは、件数・一覧・進捗率・状態別件数のすべてを自分が予定担当者または実担当者のタスクに限って計算する。SQL で集計する（NFR-001）。
- **v0.14（B-86 の記録。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：
  - `overdue.items`・`dueSoon.items` の並びは予定終了日の昇順、同日は登録順（`tasks.seq`。RV4-005）。
  - `projects` は参照できる（アーカイブ中でない）プロジェクトを名前順（日本語の照合）で並べる。**`mine=true` のときも、自分のタスクが0件のプロジェクトを出す**（`taskCount: 0`・`progressPercent: null`・`statusCounts` はすべて0・`overdueCount: 0`）。自分の担当に限るのは件数・一覧・進捗率・状態別だけで、プロジェクトの一覧は限らない（画面 7.5 の見出し「対象：全12プロジェクト・自分のタスク ○」と合う）。
  - **指定した `projectId` がアーカイブ中のときは 404 にせず、そのプロジェクトを `projects`・一覧に出さない（空の結果）**。参照できるプロジェクトの存在は隠さなくてよいため。メンバーでない・存在しない `projectId` は従来どおり 404。
- **`securityEvents`（v0.3、SEC-001。管理者の応答だけに含める）**：`[{ "kind": "admin_created"|"admin_promoted"|"mfa_enrolled"|"mfa_reset"|"admin_password_reset"|"admin_deactivated"|"admin_reactivated"（v0.7 で後ろの2つを追加。C-26）, "targetUser": UserRef, "actor": UserRef|null, "occurredAt": "…" }]`（直近7日、新しい順。監査ログから作る）。担当者・閲覧者の応答には含めない（キーそのものを出さない）。**v0.14（B-86 ⑤の記録）：応答を受ける管理者自身が対象・実行者の事象も含める**（自分を除く絞り込みはしない。知らせる情報が多い側で安全）。既知の7種類以外・対象の利用者がいない行は出さない。

### 4.6 変更履歴（DES-060）

```ts
type HistoryEntry = {
  id: number; batchId: string; occurredAt: string;                 // 秒まで表示（保存はミリ秒）
  actor: UserRef;                                                  // 利用者 ID から表示名を解決（匿名化を反映）
  operation: 'create'|'update'|'delete'|'import';
  entity: { type: 'task'|'process'; id: string; name: string;      // 名前は現在の名前（削除済みも保持）
            isDeleted: boolean };                                  // v0.16：応答の時点で削除済みか（#40）
  importTaskCount: number|null;                                    // v0.16：#40 の import の行だけ。#39 は常に null（v0.17、SEC-105）
  field: string|null;                                              // データ編 2.10 の項目名（update のとき）
  oldValue: string|null; newValue: string|null;                    // 担当者の項目は表示名に変換して返す
  importId: string|null;
};
```
- 値の表記：状態・工程は **その時点の名前**、日付 `yyyy-mm-dd`、日時 `yyyy-mm-dd hh:mm`（日本時間）、工数は小数2桁、担当者は表示名（未設定は `null`）。
- **伏せ字（v0.15、SEC-093 ②。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：管理者（運用担当）が伏せ字にした値は、`oldValue`・`newValue` に **「（管理者が伏せ字にしました）」** が入る（元の値は返さない。#39・#40 共通）。伏せ字の DB の関数はインクリメント7（データ編 2.10）。

#### 39. GET /tasks/{id}/history
- 権限：全（メンバー）。パラメータ：`limit`（既定 50・最大 200）・`offset`。
- レスポンス：`{ items: HistoryEntry[], total, limit, offset }`。**新しい順**（`occurred_at` 降順、`id` 降順。REQ-045）。登録（`create`）も1件に含む。削除済みタスクは 404（プロジェクトの履歴 40 で見る）。
- 関連：REQ-044、REQ-045。

#### 40. GET /projects/{id}/history
- 権限：**A のみ**。パラメータ：`limit`・`offset`、`entityType`（`task`｜`process`）、`taskId`、`operation`、`from`・`to`（日付、日本時間）、**`actorId`（任意。v0.16）**。
- レスポンス：同じ形。**削除済みタスクの登録・変更・削除を含む**（REQ-046）。取り込み（`import`）はタスク1件につき1行。
- **v0.16 の拡張（RV5-002・W5-16。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：
  - **`actorId`**（UUID、1つ）：操作者で絞り込む（`change_histories.actor_id = :actorId`）。UUID でなければ 400 `VALIDATION_FAILED`（`errors[]` の `actorId`・`INVALID_FORMAT`）。存在しない・無効・匿名化済みの利用者の ID は 0件（拒否しない。匿名化済みの利用者の過去の操作もこの ID で引ける）。画面の選択肢は `GET /users/directory`（管理者は全員）から作る。
  - **`entity.isDeleted`**（boolean。エントリの `entity` に追加）：応答の時点で対象が削除済みか（タスクは `tasks.deleted_at IS NOT NULL`、工程は `processes.deleted_at IS NOT NULL`）。削除の操作の行だけでなく、**後から削除された対象の、それより前の行にも `true`** が入る。画面は `true` の行に「削除済み」のバッジを付け、SCR-09 へのリンクにしない（画面編 7.12）。
  - **`importTaskCount`**（number｜null。エントリに追加）：`operation = 'import'` の行では、**このプロジェクトで、同じ `importId` の取り込みが登録したタスクの件数**（`entity_type = 'task'` の `import` の行の数）。ほかの行は `null`。1つの取り込みが複数のプロジェクトに登録したときは、プロジェクトごとの件数になる。数え方：取り込みの行は1トランザクションで書くので、同じ取り込みの行は `project_id`・`occurred_at` が同じになる。`idx_ch_project` で `(project_id, occurred_at)` を引き、`import_id` で数える（新しい索引は要らない。データ編 2.3）。ページに出た `importId` ごとに1回だけ数える。
  - 応答の形（追加分）：`entity: { type, id, name, isDeleted }`、`importTaskCount: number|null`。キーの追加なので互換あり（2.4）。#39 の応答にも同じキーが入る（`isDeleted` は常に `false`〔削除済みのタスクの #39 は 404〕）。~~`importTaskCount` は取り込みの行では同じ数え方~~ → **v0.17（SEC-105。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）：#39 では `importTaskCount` は常に `null`**（取り込みの行でも数えない）。#39 はメンバーが呼べ、数え方は削除済みのタスクも含むため、見えているタスクの数との差から取り込みの後に削除された件数が分かってしまうため。画面の #39 の履歴タブはこの値を使わない。
  - **タスク名での検索は v0.16 では足さない**（要否は PMO の判断待ち。`設計整合性チェック.md` 19.4）。
- 関連：REQ-046。

### 4.7 設定・お知らせ（DES-059）

```ts
type Status   = { id; name; isDone: boolean; sortOrder: number; version: number; taskCount?: number };   // taskCount は A だけ
type Category = { id; name; sortOrder: number; version: number; projectCount?: number };                // projectCount は A だけ
type Notice   = { id; body; displayFrom; displayUntil; maintenanceStart: string|null; maintenanceEnd: string|null;
                  createdBy: UserRef; version: number; updatedAt };
```

| # | API | リクエスト | レスポンス | エラー・動作 | 関連 |
|---|-----|-----------|-----------|------------|------|
| 44 | `GET /settings` | なし | `{ cursor, today, statuses: Status[], categories: Category[], dueSoonDays: { value: number, version: number } }`（有効なものだけ、設定順） | 全員。`taskCount`・`projectCount` は A のみ（他の人に見えないプロジェクトの件数を漏らさない）。**状態は初期で「未対応・対応中・対応済み・確認済み・完了」（完了だけ `isDone`）、`dueSoonDays` は 3、区分は「新規開発・保守運用・改善提案」**（データ編 2.5） | REQ-016、REQ-017、REQ-020、REQ-043 |
| 45 | `POST /settings/statuses` | `{ name, isDone?: false }` | 201 `Status`（末尾） | 400（30字）、409 `DUPLICATE_VALUE`・`STATUS_COUNT_OUT_OF_RANGE`（すでに10個）。（`settings.status.create`） | REQ-017 |
| 46 | `PATCH /settings/statuses/{id}` | `{ version, name?, isDone? }` | `Status` | 409 `VERSION_CONFLICT`・`DUPLICATE_VALUE`・`STATUS_DONE_REQUIRED`（最後の完了扱いを外す）。既存タスクは名称変更後の状態として残る（ID で参照）。完了扱いの変更は期限切れの判定に即時に効く（タスクの行は変えない）。（`settings.status.update`） | REQ-017 |
| 47 | `PUT /settings/statuses/order` | `{ items: [{ id, version }] }`（有効な全状態を新しい順に） | `{ items: Status[] }` | 400 `ORDER_MISMATCH`、409 `VERSION_CONFLICT`。変わった行だけ版番号を上げる。（`settings.status.reorder`） | REQ-017 |
| 48 | `DELETE /settings/statuses/{id}?version=` | | 204 | 409 **`STATUS_IN_USE`**（削除されていないタスクが1件でもある。`taskCount`）・`STATUS_COUNT_OUT_OF_RANGE`（2個になる）・`STATUS_DONE_REQUIRED`・`VERSION_CONFLICT`。**検査の順（v0.8、B-48）：版番号 → `STATUS_IN_USE` → `STATUS_COUNT_OUT_OF_RANGE` → `STATUS_DONE_REQUIRED`**。論理削除。（`settings.status.delete`） | REQ-017 |
| 49 | `POST /settings/categories` | `{ name }`（50字） | 201 `Category` | 409 `DUPLICATE_VALUE`。区分の数に上限はない（v0.9、SEC-076。2.1「並べ替え」）。（`settings.category.create`） | REQ-020 |
| 50 | `PATCH /settings/categories/{id}` | `{ version, name }` | `Category` | 409 `VERSION_CONFLICT`・`DUPLICATE_VALUE`。（`settings.category.update`） | REQ-020 |
| 51 | `PUT /settings/categories/order` | `{ items: [{ id, version }] }` | `{ items: Category[] }` | 400 `ORDER_MISMATCH`、409。（`settings.category.reorder`） | REQ-020 |
| 52 | `DELETE /settings/categories/{id}?version=` | | 204 | 409 **`CATEGORY_IN_USE`**（アーカイブ中のプロジェクトも使用中に数える）・`VERSION_CONFLICT`。（`settings.category.delete`） | REQ-020 |
| 65 | `PUT /settings/statuses` | `{ baseCursor, items: [{ id, version, name, isDone } \| { name, isDone }] }`（**有効な状態の望む姿の全件を表示順に**。既存の行は `id`・`version`・`name`・`isDone`、新しい行は `id`・`version` なし） | `{ items: Status[], cursor }`（反映後の有効な全件、設定順。`taskCount` を含む） | 下の「一括保存（#65・#66）」。各行の `isDone` は必須（v0.11）。（`settings.status.replace`。1要求で1件。v0.11、RV2-017(a)） | REQ-017、NFR-014 |
| 66 | `PUT /settings/categories` | `{ baseCursor, items: [{ id, version, name } \| { name }] }`（区分の全件を表示順に） | `{ items: Category[], cursor }`（`projectCount` を含む） | 同上。（`settings.category.replace`。1要求で1件。v0.11、RV2-017(a)） | REQ-020、NFR-014 |
| 53 | `PATCH /settings/due-soon-days` | `{ version, value }` | `{ value, version }` | 400 `OUT_OF_RANGE`（0〜14の整数のみ。`-1`・`15` は拒否）、409。変更は変更番号により全利用者の画面へ即時に反映（DES-061）。（`settings.due_soon_days.update`） | REQ-043、NFR-014 |
| 8 | `GET /notices/active` | なし | `{ items: [{ id, body, displayFrom, displayUntil, maintenanceStart, maintenanceEnd }] }`（現在が表示期間内のもの＝`displayFrom ≤ 現在 < displayUntil`。複数可。**並びは表示開始の新しい順（`displayFrom` の降順）**。v0.8、B-46①。登録者・版は返さない） | **認証なし**（ログイン画面を含む全画面の上部の帯）。セッション・CSRF を読まず、操作に数えない。制限状態のセッションがあっても、保守中も応答する。画面は60秒ごとに取り直す（画面編 5.2） | NFR-023 |
| 54 | `GET /notices` | `limit`（1〜200、既定50）・`offset`（0以上） | `{ items: Notice[], total, limit, offset }`（**登録の新しい順**＝作成日時の降順。v0.8、B-46②。終了したもの・表示前のものを含む全件） | A のみ | NFR-023 |
| 55 | `POST /notices` | `{ body, displayFrom, displayUntil, maintenanceStart?, maintenanceEnd? }` | 201 `{ notice: Notice, warnings: Warning[] }` | 400（期間の前後、停止予定は両方あるか両方ない）。**警告**（保存はする）：`MAINTENANCE_SHORT_NOTICE`（停止予定の開始が登録から3日未満）、`MAINTENANCE_OUTSIDE_WINDOW`（22:00〜翌6:00 の外）。`Warning = { code, message }`。（`notice.create`。v0.9、SEC-071：`detail` に本文を記録する） | NFR-023 |
| 56 | `PATCH /notices/{id}` | `{ version, body?, displayFrom?, displayUntil?, maintenanceStart?, maintenanceEnd?, endNow?: true }` | `{ notice, warnings }` | 400（変更後の値で期間の前後を検査）、409 `VERSION_CONFLICT`。**表示を終わらせる・予約を取り消すときは `endNow: true`**（v0.9、SEC-071。下の「お知らせの削除と終了」。削除の操作はない）。**警告は停止予定（`maintenanceStart`・`maintenanceEnd`）を変えた要求のときだけ返す**（表示期間・本文だけの変更では返さない。v0.8、B-46④）。停止予定は両方に `null` を送ると消せる。（`notice.update`。v0.9、SEC-071：`detail` に本文を記録する） | NFR-023 |

**お知らせの削除と終了（v0.8、B-47・W2-5。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-15〕）**

- お知らせの「削除」は **表示の終了** で行う。`DELETE /notices/{id}` は設けない。
- **お知らせは API の操作で物理削除されることはない**。終了したお知らせも一覧（#54）に残り、表示期間を編集すれば再び表示できる。DB から消えるのは、保持期間の定期処理（`display_until` から1年。データ編 2.11 の DES-067）だけである（v0.9 で PMO が改めて確認）。
- **v0.9（SEC-071・C-28 案 B。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-15〕）：表示の終了と予約の取り消しは、サーバーの時刻で行う**（v0.8 までの「画面が現在の日時を `displayUntil` に送る」をやめる。端末の時計に頼らない。RV2-008(a)）：
  - #56 の要求に **`endNow: true`** を付ける（`version` は必須のまま）。`endNow` は `true` だけを受け付ける。**`displayFrom`・`displayUntil` と同時には指定できない**（同時に送ると 400 `VALIDATION_FAILED`。`errors[]` の `field` は `endNow`、`code` は `INVALID_FORMAT`）。本文・停止予定との同時の指定は妨げない。
  - サーバーは書き込みのトランザクションの中の現在の時刻（`now`）で、`displayUntil = now` にする。**`displayFrom` が未来のとき（予約。`displayFrom >= now`）は、`displayFrom = now − 1秒` にもする**（`display_from < display_until` の制約を満たし、一度も表示されないまま終了の状態になる。期間の値は取り消しの時刻になる）。表示中（`displayFrom < now`）の `displayFrom` は変えない。
  - 判定の順序は 2.8 の「アーカイブの概念がない管理者の書き込み」のとおり（入力の検査 → 存在 → 版番号）。警告は停止予定を変えた要求のときだけ（従来どおり）。
  - 画面：表示中の行の［表示を終了］と、予約の行の［予約を取り消す］が、どちらもこの要求を送る（画面編 7.16）。
  - **すでに終了したお知らせ（`displayUntil <= now`）への `endNow: true` は、何も変えずに 200**（変更なしの更新。版を進めず、監査ログも書かない。2.1。版の照合は先に行う。v0.10、PMO の決定、`設計整合性チェック.md` 15.5 の 3）。
  - 予約の判定 `displayFrom >= now`（同時刻を含む）→ `displayFrom = now − 1秒` は PMO が確認した（v0.10、15.5 の 4）。
- **監査ログの本文（v0.9、SEC-071。PMO の決定）**：`notice.create`・`notice.update` の `detail` に **本文（登録・更新の後の `body`。1,000文字以下）** を入れる。公開する文で秘密ではないため、伏せない。本文を変えない更新（`endNow` だけなど）でも、その時点の本文を入れる（何を公開していたかを1件の記録で確かめられるように）。`endNow` の更新は `detail.endNow = true` と、変わった期間の項目名を入れる。
- 入力の文字（v0.9、SEC-069）：本文はデータ編 2.12(1) の「受け付けない文字」の複数行の集合に当たれば `INVALID_FORMAT`。

**一括保存（#65・#66。v0.9、RV2-002。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-15〕）**

SCR-15 の状態タブ・区分タブの［変更を保存］を、タブごとに **1回の要求** で原子的に反映する（画面編 7.15）。単体の #45〜#52 は API として残す（変更しない）。

| 項目 | 決定 |
|------|------|
| 権限 | 管理者のみ（2.8 の「状態・区分・期限間近日数の設定」の行）。ガード → 実行者の読み直し（B-50）は他の管理者の書き込みと同じ |
| 要求 | `{ baseCursor, items }`（v0.10：`baseCursor` は下の注記）。`items` に **望む姿の全件を表示順に** 並べる。**既存の行**は `{ id, version, name, isDone }`（区分は `isDone` なし）、**新しい行**は `id`・`version` を持たない `{ name, isDone }`（区分は `{ name }`）。**状態の各行の `isDone` は必須**（既存の行・新しい行とも。既定値はない。省略は 400 `VALIDATION_FAILED`、`errors[]` の `field` は `items[i].isDone`、`code` は `REQUIRED`。真偽値でなければ `INVALID_TYPE`。v0.11、RV2-017(c)。単体の #45 の `isDone?: false` とは異なる：一括保存は望む姿の全件を送るため、完了扱いを暗黙に決めない） |
| 送らなかった行 | 有効な行のうち `items` にないものは **論理削除** する |
| 原子性 | 追加・名前と完了扱いの変更・論理削除・並び順の振り直しを **1つの書き込みトランザクション**（直列化のロックの中）で行う。どれか1つでも検査に通らなければ **何も反映しない**（0件）。途中の状態が他の利用者に見えることはない |
| 検査（入力。400） | `items` は配列で 0〜1,000 件（超えれば `TOO_LONG`。状態の個数の 2〜10 は下の業務規則の 409 で判定する）。各行の `name` は単体の API と同じ（状態30字・区分50字、受け付けない文字。データ編 2.12(1)）。`id` は UUID の形。同じ `id` が2回あれば `errors[]` の `field` は `items[i].id`、`code` は `DUPLICATE`。`id` が状態（区分）として存在しない（一度も作られていない）ものは `INVALID_REFERENCE`。未知の項目は `UNKNOWN_FIELD` |
| 検査（名前の一意。409） | 反映後の有効な全件の中で名前が一意であること。違反は 409 `DUPLICATE_VALUE`（`errors[]` の `field` は `items[i].name`）。**判定は反映後の姿だけで行う**ため、名前の入れ替え（A↔B）・削除する行の名前を新しい行や他の行に付けることは許す（実装の注意：部分一意索引 `uq_statuses_name_active`・`uq_categories_name_active` は行ごとに即時に検査されるため、入れ替えは一時的な名前を経由するなど、トランザクションの途中で索引に当たらない順で書く） |
| 検査（版。409） | `items` の既存の行の **すべて**（変えない行も含む）の `version` が現在と一致すること。1つでも違えば 409 `VERSION_CONFLICT`（2.1「並べ替え」と同じく、最初に違った行の最新の内容つき）。他の管理者が論理削除した行が `items` にあれば 409 `VERSION_CONFLICT`（`conflict.deleted = true`、`current = null`。B-42） |
| 検査（業務規則。409） | 状態：反映後の有効な状態が **2〜10 個**（`STATUS_COUNT_OUT_OF_RANGE`）、**完了扱いが1つ以上**（`STATUS_DONE_REQUIRED`）。**使用中の行を削除しない**：削除される状態に削除されていないタスクがあれば `STATUS_IN_USE`、削除される区分を使うプロジェクト（アーカイブ中を含む）があれば `CATEGORY_IN_USE`。**使用中の 409 の拡張メンバー（v0.11、RV2-017(b)）**：problem の最上位の `taskCount`（区分は `projectCount`）は **使用中のすべての削除対象の行の件数の合計**。あわせて **`inUse[]`** に使用中の行を1件ずつ並べる（状態：`{ id, name, taskCount }`、区分：`{ id, name, projectCount }`。`name` は削除前の名前、件数はその行の件数。件数が0の行は入れない。並びは削除される行の現在の設定順）。最上位の `id` は `inUse[0].id`（v0.10 までの「最初に当たった行」と同じ値。互換のため残す）。例：`{ "code": "STATUS_IN_USE", "id": "…", "taskCount": 7, "inUse": [{ "id": "…", "name": "保留", "taskCount": 5 }, { "id": "…", "name": "差し戻し", "taskCount": 2 }] }`。単体の #48・#52 は従来どおり `taskCount`・`projectCount` だけ |
| 検査の順 | 2.8 の「アーカイブの概念がない管理者の書き込み」と同じく **入力の検査（400）→ 版番号（409）→ 名前の一意（409）→ 業務規則（409）**。業務規則の中は #48 と同じく `IN_USE` → `COUNT_OUT_OF_RANGE` → `DONE_REQUIRED` |
| 並び順 | `items` の順に `sort_order` を **1 からの連番** にする（データ編 2.2.8 の注記と同じ。番号・名前・完了扱いのどれかが変わる行だけ `version` を上げる。何も変わらない行は版を上げない）。削除した行の `sort_order` は触れない |
| 変更なし | 反映後の姿が現在と同じなら、版の照合のうえで何も変えずに 200（2.1「変更なしの更新」）。監査ログも書かない |
| 変更履歴・監査 | **v0.11（RV2-017(a)。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-15〕）：1要求につき監査ログを1件** 書く。action は **`settings.status.replace`**（区分は **`settings.category.replace`**）、`target_type` は `status`（`category`）、`target_id` は空、`result` は `success`。`detail` に全差分を入れる：`created[]`（追加した行。状態 `{ name, isDone }`、区分 `{ name }`）、`deleted[]`（論理削除した行 `{ id, name }`）、`updated[]`（残った既存の行のうち何かが変わった行。`{ id, name?: { from, to }, isDone?: { from, to }, sortOrder?: { from, to } }`。変わった項目だけ）、`order`（反映後の有効な全件の ID を設定順に。追加した行の ID はここで分かる）。**行ごとの `.create`・`.update`・`.delete`・`.reorder` は書かない**（v0.9・v0.10 の「単体の API と同じ」を置き換える）。変更なし（下の行）のときは書かない。単体の #45〜#52 は従来どおり行ごとの action。状態・区分は変更履歴（`change_histories`）の対象外（データ編 2.10）。対象の更新と同じトランザクション。監査の検索・警報の条件はデータ編 2.11 の注記に従い `.replace` も対象にする |
| 応答（200） | `{ items, cursor }`：反映後の有効な全件（設定順。管理者向けの件数 `taskCount`・`projectCount` を含む、#44 と同じ形）と、反映後の `current_change_no()`。変更番号はトリガーが付けるので、他の利用者には `GET /sync` の `global`（`statuses`・`categories`）で伝わる（NFR-014） |
| 単体の API との関係 | #45〜#52 の規則（名前の長さ・一意・個数・完了扱い・使用中）を、反映後の姿に対して1回で当てはめたものである。画面（SCR-15）は #65・#66 だけを使う |

- **`baseCursor`（v0.10。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-15〕、`設計整合性チェック.md` 15.5 の 1、案 A）**：要求の最上位に **`baseCursor`（整数、必須）**＝画面が一覧を読んだときの #44 の応答の `cursor`（一括保存の成功の後は、その応答の `cursor`）を付ける。サーバーは、**`items` にない有効な行のうち、`baseCursor` より後に作られた・変更された行**（行の `change_no > baseCursor`）が1つでもあれば **409 `VERSION_CONFLICT`**（`conflict` はその行の最新の内容。最初に当たった1行）を返し、何も反映しない。画面が知らない他の管理者の追加・変更を、送らなかったことを理由に論理削除しない。判定は「検査（版）」と同じ段階で行う。`baseCursor` の欠落・形式の誤りは 400 `VALIDATION_FAILED`（`field = baseCursor`）。

**お知らせの入力と警告の細目（v0.8、B-46③④）**

- 日時は秒まで受け付ける（オフセット付き・`Z` 可。範囲は実績日時と同じ日本時間の 2000〜2099）。分未満を拒否するのは実績日時だけ（2.1）。
- 表示期間・停止予定はどちらも **開始 < 終了**（同時刻も不可。DB の CHECK と同じ）。違反は `DATETIME_ORDER`（`field` は `displayUntil`／`maintenanceEnd`）。停止予定が片方だけなら、残る側の項目に `REQUIRED`。`PATCH` は保存済みの値と合わせた変更後の値で検査する。
- 警告（保存はする）の判定：`MAINTENANCE_SHORT_NOTICE`＝停止予定の開始が、登録（更新）の時点から3日未満（ちょうど3日は警告なし）。`MAINTENANCE_OUTSIDE_WINDOW`＝停止予定の開始と終了が **1つの保守時間帯（日本時間のその日の22:00〜翌6:00）に収まらない**（2晩にまたがる場合も警告）。画面は登録の前に入力から同じ判定をして確認ダイアログを出す（画面編 7.16）ため、判定の関数は共有パッケージに置き、画面とサーバーで同じものを使うことを推奨する（今はサーバーの `routes/notice-warnings.ts`。W2-10）。

### 4.8 変更確認（差分取得のポーリング）DES-061

画面は一覧・かんばん・ガント・ダッシュボードを開いている間、**20秒ごと**に呼ぶ（裏のタブでは止め、表に戻ったらすぐ1回。ADR-005）。**操作に数えず、無操作60分の失効を延ばさない**。**v0.14（RV4-001。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）：変更確認の結果で画面が行う取り直し（ビュー・設定・名簿・プロジェクト・開いているタスクとその履歴）も操作に数えない**。画面はそれらの GET に `X-Background-Refresh: 1` を付け、サーバーは `activity: 'none'` として扱う（2.1「背景の取り直しの印」）。`/sync` 自体を数えなくても、取り直しが数えられると、他の人が見える範囲で何かを変えるたびに無操作の判定が延び、NFR-009 が働かないため。

#### 57. GET /sync?since=<cursor>
- 権限：全（メンバーの範囲）。パラメータ：`since`（必須。直前の `cursor`。最初は一覧・ビュー・`/auth/session`・`/settings` の応答の `cursor`）、`projectId`（任意、繰り返し可。表示中のプロジェクトだけに絞る）。
- **`since` の進め方（v0.14、RV4-002。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：ビュー（一覧・かんばん・ガント・ダッシュボード）の応答の `cursor` を使うのは **最初の1回だけ**。以後の `since` は **`/sync` の応答の `cursor` だけで進める**。自分の書き込みの後の取り直しや、変更確認で起きた取り直しで返るビューの `cursor` が新しくても、`since` を進めない。ビューの取り直しで分かるのはそのビューの行だけで、ビューの `cursor` まで `since` を進めると、その間の `global`（状態・区分・設定・お知らせ・利用者）・`members`・ビューの外で開いているタスクの変更を黙って飛ばすため（下の `cursor` の行の「取りこぼさない」の前提を画面の側で崩さない）。自分の書き込みを他の人の変更として強調しない目的は、画面の「自分の書き込みの記録」で満たす（画面編 5.3）。
- レスポンス（200）：

```json
{
  "cursor": 1210,
  "reset": false,
  "today": "2026-11-14",
  "buildId": "2026.11.14-a1b2c3d",
  "sessionIdleExpiresAt": "2026-11-14T11:32:15+09:00",
  "changes": {
    "tasks":     { "changed": ["id", "…"], "deleted": ["id"], "overflow": false },
    "processes": { "changed": ["id"], "deleted": [] },
    "projects":  { "changed": ["id"] },
    "members":   { "changedProjectIds": ["id"], "mine": false },
    "global":    ["statuses", "settings"]
  }
}
```

| 項目 | 内容 |
|------|------|
| `cursor` | 応答時点の最新の変更番号。次の `since` に使う。**データを読む前に確定している最新の番号**（データ編 2.7(2)）なので取りこぼさない |
| `reset` | `since` が現在の最新より大きい（DB の復元などで巻き戻った）とき `true`。画面は全データを取り直す |
| `today`・`buildId` | 日本時間の当日（日付が変わったら期限の強調を更新）。サーバーのビルド ID（画面のものと違えば再読み込みを促す。値は `BUILD_ID`。**本番では必須**。2.4） |
| `sessionIdleExpiresAt` | このセッションが無操作で失効する時刻（読むだけで延ばさない）。別のタブでの操作も反映されるので、画面はこの値でログイン期限の予告の時刻を決める（v0.2、整合性チェック D-03） |
| （開いているタスクの更新者） | 返さない（ID だけ）。画面は `tasks.changed` に開いているタスクの ID があれば `GET /tasks/{id}` で最新を取り、`lastUpdatedBy`・`updatedAt` で通知する（整合性チェック D-11） |
| `tasks.changed` | 変更番号が `since` より後の、**参照できる範囲の** タスクの ID（新規・更新。状態の移動・並び順・日程・担当者を含む）。論理削除されたものは `deleted` に入れる |
| `tasks.overflow` | 変更が500件を超えるとき `true`（`changed`・`deleted` は空）。画面は表示中のビューを全部取り直す（CSV 取り込みの直後など） |
| `processes`・`projects` | 参照できる範囲の工程・プロジェクト（作成・名前・アーカイブ・復元）の ID。工程の削除は `deleted` |
| `members` | `mine: true`＝**自分のメンバーとしての所属が増減した**（見えるプロジェクトが変わった）。画面は全データを取り直す。`projectId` の絞り込みに関係なく伝える。**管理者は全プロジェクトが見えるため、`mine` は常に `false`**（v0.14、B-82 ⑥の記録）。`changedProjectIds`＝自分が見えるプロジェクトのメンバーの変更（担当者の選択肢の取り直し。`projectId` で絞る） |
| `global` | 全体に関わる変更があった集合の名前：`statuses`・`categories`・`settings`（期限間近日数）・`notices`・`users`（表示名・有効／無効・匿名化）。画面は該当の `GET /settings`・`/users/directory`・`/notices/active` を取り直し、必要なら表示中のビューも取り直す（REQ-017・REQ-043・NFR-014：変更が即時に全利用者へ）。`notices` はお知らせの登録・編集・終了のときだけ（下の「お知らせの表示期間の切り替わり」） |

- **参照できる範囲の絞り方**：管理者は全プロジェクト、担当者・閲覧者は有効なメンバーのプロジェクト（`project_members.deleted_at IS NULL`）のタスク・工程・プロジェクトだけを返す。**メンバーでないプロジェクトの変更は、存在を含めて返さない**（NFR-010）。メンバーから外された場合は `members.mine = true` で伝わり、画面の再取得で見えなくなる（除外前のタスクの個別の `deleted` は返さない）。
- **処理**：`since` 以後の変更番号を持つ行を、タスク・工程・メンバー・プロジェクト・状態・区分・設定・お知らせ・ユーザーの各表で調べる（`change_no` の索引）。書き込みの直列化（データ編 2.7(3)）により、`cursor` より小さな番号の変更が後から現れることはない。応答は変更がなければ数百バイト。
- 画面の動作（参考）：`changed` の ID のうち表示中のものだけを取り直す。ドラッグ中のカードは触らず、操作の完了後に反映する（画面の設計）。取り直しの要求には `X-Background-Refresh: 1` を付ける（v0.14、RV4-001。2.1）。
- **お知らせの表示期間の切り替わり（v0.14、B-83・コードレビュー 3.2。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕）**：`/sync` は、お知らせの表示期間の開始・終了の時刻が来たことを伝えない（時刻が来ただけでは変更番号が進まない。`global.notices` はお知らせの登録・編集・終了のときだけ）。そのため画面は次のとおりにする（画面編 5.2）：
  - `global.notices` が来たら、その場で `GET /notices/active`（#8）を取り直す。
  - ウィンドウの焦点が戻ったときにも取り直す（画面のキャッシュの鮮度は60秒）。
  - **60秒ごとの定期の取り直しを続ける**（予約したお知らせの表示の開始を拾うため。#8 は表示中のものしか返さないので、画面は次の開始の時刻を知らない）。
  - 表示の終了は、端末の時計で `displayUntil` を過ぎたお知らせを隠す（通信しない）。端末の時計のずれは、60秒以内の取り直しで正される。当日・期限の判定に端末の時計を使わない規則（`today`）とは別の用途として認める。
  - これらの取り直しは背景の取り直し（2.1 の印を付ける。#8 はもともと操作に数えない）。#8 はサーバーで10秒保持・最大20件（SEC-070 ①②）のため、DB の負荷は増えない。
  - **将来の任意の改善（今は採らない）**：認証済みの `/sync` の応答に「次にお知らせの表示が切り替わる時刻」（`noticesNextChangeAt`）を足せば、その時刻に1回だけ取り直せ、60秒の定期の取り直しをやめられる。#8（認証なし）には足さない（予約の存在が分かってしまうため）。採るときはキーの追加なので互換あり（2.4）。
- エラー：400 `VALIDATION_FAILED`（`since` が負・非整数）、401（セッション切れ。画面はログイン画面へ）、404（指定した `projectId` がメンバーでない）。
- 関連：REQ-056（60秒以内：20秒間隔＋取得・描画）、REQ-009、REQ-017、REQ-043、NFR-009、NFR-010。

### 4.9 CSV 出力（DES-062）

#### 58. GET /tasks/export
- 権限：全（メンバーの範囲）。パラメータ：`GET /tasks` と **同じ絞り込み・`sort`**（条件に合う **全件** を出力）。**`limit`・`offset` を含め、これ以外のクエリは受け付けず、未知のクエリとして 400 `VALIDATION_FAILED`（`UNKNOWN_FIELD`）**（v0.13、PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-16〕。#41 と同じ。2.1「クエリの検査」。v0.12 までの「無視」を改めた）。
- レスポンス（200）：`Content-Type: text/csv; charset=utf-8`、`Content-Disposition: attachment; filename="tasks-20261114-1530.csv"`（日本時間の日時）、`Cache-Control: no-store`。~~サーバーが逐次書き出す~~ → **v0.16（実装メモ B-97。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）：サーバーは 2,000件ずつ読んで本文を作り、全件を作り終えてから1回で返す**（途中で読み取り・監査の記録が失敗しても、切れた CSV を返さないため）。5,000行 10秒以内（NFR-003）。本文の断片は `Buffer` で持ち `Buffer.concat` でつなぐ（文字列の `join` と `Buffer.from` の二重の写しを作らない。RV5-011 ①・SEC-098 ④）。20,000件・長いメモでのメモリの最大は stg の前の性能確認で測る（SEC-098 ②）。
- 形式（REQ-047・REQ-051、基本設計 5.7）：BOM 付き UTF-8、改行 CRLF（セルの中の改行は LF）、**すべての値をダブルクォートで囲む**（`"` は `""`）。1行目は見出し。列は5.1。**文字列の列には CSV インジェクション対策を施す（DES-064。5.2）**。
- エラー：400 `VALIDATION_FAILED`、404（指定した `projectId` がメンバーでない）、**429 `RATE_LIMITED`（v0.16、SEC-098 ①：同じ利用者の出力がすでに実行中。~~`Retry-After: 5`~~ → `Retry-After: 1`〔v0.17、RV5-023。実装 B-104 に合わせた〕）**。
- **同時実行（v0.16、SEC-098 ①。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：**利用者ごとに同時1本**。#59 の検査の同時1本と同じ作り（タスクの中の集合。2.1「利用者ごとの制限はタスクごと」）で、2本目は 429。全体の回数の制限・しきい値の警報（SEC-003・006）はインクリメント7。
- **出力の制限値（v0.18。実装メモ B-124。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-19〕。値は暫定で、発注者の確認待ち）**：値は共有の定数 `EXPORT_LIMITS` の1か所。**v0.20（発注者の決定（2026-11-21））：値は今は決めず、stg で測ってから決める。それまで下の暫定値のまま。**
  | 制限 | 暫定値 | 超えたとき |
  |------|-------|-----------|
  | 利用者ごとの回数 | **1分あたり5回**（400・404 は数えない） | 429 `RATE_LIMITED`（`Retry-After`：窓の残りの秒数） |
  | 利用者ごとの同時実行 | **同時1本**（上の行） | 429 `RATE_LIMITED`（`Retry-After: 1`） |
  | 全体の同時実行 | **ECS のタスクごとに同時2本**（20,000件・メモ2,000文字で1本あたり約330MB のため。SEC-098 ②） | 429 `RATE_LIMITED`（`Retry-After: 1`） |
  | 24時間の量の警報 | 利用者ごとに、直近24時間の成功した出力が **30回以上 または 合計20万行以上**（監査ログ `csv.export` から数えるのでタスクをまたぐ） | 止めない。警報のログ `securityEvent: csv_export_threshold`（ADR-007 のアラーム） |
  - 回数・同時本数の数え方は、他の利用者ごとの制限と同じく ECS のタスクごとのメモリ（2.1）。台数が k なら上限も最大 k 倍になるが、目的は1人による使い切りの抑止で、正確さは求めない。
  - **429 の理由は区別しない**（problem の拡張の印を足さない）。画面は回数・同時本数のどちらでも1つの文を出す（画面編 7.6.6）。
  - 同時本数の枠を空ける時（SEC-114：送信中は数えていない）と送信時間の上限は、backend-developer の修正の結果に合わせて次の版で書く（**未決**。20章）。
- 動作：出力の事実（行数・条件の要約）を監査ログに記録（`csv.export`。応答の前に書き、書けなければ出力しない。`detail` は行数と条件の ID・指定値だけで、名前・本文は入れない）。出力件数の上限は設けない（前提規模 20,000件で動くこと）。
- 並び：#33 と同じ `buildTaskQuery` の並び。既定（`sort` なし）は登録順（`tasks.seq` の昇順）、同順位も `seq`（2.3。v0.14、RV4-005）。
- 関連：REQ-047、REQ-051、NFR-003。受入基準：行数（見出しを除く）と順序が画面の一覧と一致。

### 4.10 CSV 取り込み（DES-063）

**3段階**（基本設計 3.4）：①アップロードと全行の検査（登録しない）→ ②確認と担当者名の対応付け → ③確定（1トランザクション。**全件か0件**）。取り込み途中のデータは DB（`csv_imports`・`csv_import_rows`）に **24時間だけ** 置く（データ編 2.2.14）。ファイルの原本は保存しない。ステータスは `validated`→`committed`／`discarded`。
- **v0.16（SEC-101 ①。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：期限（`expiresAt`＝検査の時刻＋24時間）を過ぎた取り込みは、**状態によらず**（確定済み・破棄済みも）定期処理で `csv_imports` の行ごと削除する（`csv_import_rows` は CASCADE。データ編 2.11 の DES-067。定期処理はインクリメント7）。削除の後は、作った本人でも #60〜#63 は **404**（確定の結果も読めない）。期限から削除まで（定期処理は毎時。最大約1時間）の間は、`validated`・`discarded` は 409 `IMPORT_EXPIRED`、`committed` は 200（`status: "committed"`＋`result`）のまま。登録したタスク・プロジェクトは消えず、変更履歴（`import_id`）と監査ログ（`csv.import.commit`）で追える。

```ts
// v0.16：#62 の応答・確定後の #60 の result の形（共有の CommitImportResponse。B-100）
type CommitImportResponse = {
  importId: string; status: 'committed';
  created: { categories: number; projects: number; processes: number; tasks: number };
  addedMembers: number; excludedExampleRows: number;
  createdProjects: { id: string; name: string }[];   // v0.16：新しく作ったプロジェクト（必須。0件は []）
};
```

```ts
type ImportSummary = {
  id: string; version: number; status: 'validated'|'committed'|'discarded';
  fileName: string; encoding: 'UTF-8'|'Shift_JIS';
  totalRows: number;                    // 登録対象のデータ行（記入例・空行を除く）
  excludedExampleRows: number;          // 「記入例の行を N 行除外」（REQ-048）
  unknownColumns: string[];             // 読み飛ばした未知の見出し（表示用の名前。最大50件・1件100文字。v0.16〜v0.17）
  unknownColumnCount: number;           // v0.16：読み飛ばした未知の見出しの総数（必須）
  newProjects: { name: string; categoryName: string; taskCount: number }[];
  newCategories: string[];              // 新しく作る区分（U-16）
  newProcesses: { projectName: string; name: string }[];
  existingProjects: { id: string; name: string; taskCount: number }[];
  unmatchedAssignees: { sourceName: string; plannedRowCount: number; actualRowCount: number;
                        mapping?: { userId: string|null } }[];   // 登録ユーザーと一致しない名前（REQ-050）
  membersToAdd: { userId: string; displayName: string; projectName: string }[];   // P-5
  warnings: { code: string; message: string; count?: number }[];
  expiresAt: string;
  result?: CommitImportResponse;        // v0.16：確定済み（status: committed）のときだけ（B-99・W5-1）
};
```
- `unknownColumns`（v0.16、SEC-100）：**最大50件・1件100文字まで**（超えた分は数だけを `unknownColumnCount` に入れる。`unknownColumnCount` は読み飛ばした未知の見出しの総数）。受け付けない文字（データ編 2.12(1) の1行の項目の集合）を含む名前は、その文字を `�`（U+FFFD）に置き換えて示す（保存・表示用。取り込む値ではない）。重複は除く（`Set`）。画面は各名前を `<bdi>` で囲み、総数が件数を超えるときは「ほか N 件」を添える（画面編 7.13.4）。型は `unknownColumns: string[]; unknownColumnCount: number`。~~上限の値・置き換えの方法・キー名は、backend が SEC-100 の修正で決めたものを正とし、違えば次の版で本書を合わせる~~ → **v0.17（RV5-017・SEC-100。実装 B-103 ②に合わせて確定）**：上限は **50件・1件100文字**、置き換えは **受け付けない文字（1行の項目の集合と改行）を U+FFFD に**、キー名は `unknownColumns`・`unknownColumnCount`（必須の整数）で確定。`csv_imports` に列は足さず、載せきれなかった件数は保存の `warnings` に内部のコード `UNKNOWN_COLUMNS_OMITTED`（`count`）で持ち、応答では `unknownColumnCount`（＝保存した件数＋載せきれなかった件数）に直して `warnings` からは外す。重複の除き方は、いまの実装では100文字に切って置き換えた **後の表示用の名前** で判定する（先頭100文字が同じ別の見出しは1件に数える。RV5-022〔Nit〕で切る前の文字列での判定に直すかは backend の任意）。

#### 59. POST /csv-imports
- 権限：A。`Content-Type: multipart/form-data`、フィールド `file`（1つ）。CSRF トークン必須。
- 検査（全行。DES-066）：文字コードの判定（BOM→UTF-8／UTF-8 として厳密に読めるか→だめなら Shift_JIS〔CP932〕。v0.16：`TextDecoder` の `fatal: true`。5.3 前処理 1）→ 見出し行の検出（「案件名」と「タスク」を含む最初の行。先頭100レコードまで）→ 列の判別（見出し名。順序不問）→ 全データ行の検査。5MB・5,000行まで。**1行の列は200まで**（v0.16、SEC-097。超えたら `CSV_TOO_MANY_COLUMNS`）。解析時間に上限（10秒。v0.16：見出し探し・データ行の処理の途中でも100レコードごとに判定し、超えたら `CSV_TIMEOUT`。B-96 ⑨・SEC-097 ④）。
- **同時実行**：同じ利用者の検査は同時1本（2本目は 429 `RATE_LIMITED`。B-98）。
- **検査の実行の仕方（v0.17、SEC-104 ⑤・実装 B-103 ⑤。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：
  - 検査（`validateCsv`）は **作業用スレッド（Node の `worker_threads`）** で動かし、メインのイベントループ（ほかの API）を止めない。検査のたびに1本起動する（起動に約0.5秒かかり、10秒の中に含む。PMO が受け入れた）。
  - **10秒で強制停止**（メイン側のタイマーで `terminate()`）。スレッドの中でも同じ10秒の上限で途中の判定（`CSV_TIMEOUT`）を行う。結果・エラー・スレッドの終了・タイマーのどれが先に来ても1回だけ決まり、どの経路でもタイマーを解除してスレッドを止める。時間切れは `CSV_TIMEOUT`。
  - **スレッドのヒープの上限は 256MB**（`resourceLimits.maxOldGenerationSizeMb`）。超えたら `CSV_TIMEOUT` と同じ扱い。そのほかのスレッドの失敗は 500。
  - スレッドには **`env: {}`**（環境変数を渡さない。秘密を見せない）。渡すのは本文と参照データ（状態名・区分名・プロジェクト・有効な利用者の ID と表示名）の複製だけ。
  - **全体の同時数の上限は設けない**（管理者が少数の前提）。同じ利用者は同時1本（上の行）。この判定は ECS のタスクごと（2.1「利用者ごとの制限はタスクごと」）なので、タスクをまたぐと同じ利用者でも2本動きうる。
  - 配布物はスレッドの入口 `dist/validate-worker.js` を `server.js` と同じ場所に置く（`tsup` の entry）。
  - **stg の前の性能確認（SEC-104 ①）**：本番と同じ大きさの ECS のタスクで、**#59（5MB・最悪の入力）を2〜3本同時に送ったときの他の API の p95・メモリの最大値**（あわせて正しい5,000行の検査が10秒以内か）を測る（5.5 #10）。結果によって、タスクごとの同時数の上限などを検討する。
- **multipart の上限（B-94）**：ファイル 5MB・1つ、項目 2・部品 3。取り込みのルートの中だけに登録し、ほかの API は JSON だけ（それ以外は 415）。項目名が `file` 以外・2つ目のファイルは 400 `MALFORMED_REQUEST`。ファイル名はパス（`/`・`\`）・制御文字・見えない文字を除き 255文字以内（空なら `upload.csv`）。
- レスポンス（201）：`ImportSummary`（`status: "validated"`）。`warnings` の例：`DUPLICATE_FILE`（同じ内容のファイルを以前に確定している。監査ログのハッシュで判定）、`LEADING_APOSTROPHE_REMOVED`（件数。DES-064）、`FORMULA_LIKE_VALUES`（式として解釈されうる文字で始まる値の件数。DES-064）。
- エラー：
  - **400 `CSV_VALIDATION_FAILED`**：1件でもエラーがあれば **0件登録**。`errors[]` に ~~全件~~ **先頭から最大5,000件**（v0.16。下記）（`row`＝先頭からのレコード番号＝Excel の行番号、`no`＝CSV の「No.」、`field`＝見出し名、`value`＝セルの元の値〔先頭100文字〕、`code`、`message`、`hint`＝直し方〔5.4〕）。例「3行目（No.1）：予定納期の形式が不正です」（REQ-049）。ファイル全体の問題は `row: null`。
  - **エラーの件数の上限（v0.16、実装メモ B-96 ⑧・RV5-001・RV5-008。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：応答に載せる行のエラーは **5,000件まで**（最悪 75,000件・数十 MB の応答を避ける）。problem の拡張に **`errorCount`（エラーの総数。常に返す）** と **`errorsTruncated`（`errors[]` を切り詰めたら `true`、それ以外は `false`）** を入れる。切り詰めは **全件を行番号の昇順（同じ行は列の順）に並べた後の先頭5,000件**（追加した順ではない。RV5-008）。総数とコードの内訳（監査の `codes`）は全件で数える。`detail` は切り詰めたとき「エラーが {errorCount} 件あります（先頭の 5,000 件を表示）」。0件登録の原則は変わらない。REQ-049 の「全件」は、総数を示し先頭から表示することで満たす（画面編 7.13.3）。
  - 413 `FILE_TOO_LARGE`（5MB 超）、415 `UNSUPPORTED_MEDIA_TYPE`、429 `RATE_LIMITED`（同じ利用者の検査が実行中）。
- 動作：検査に成功したら `csv_imports`（`validated`）と、行ごとの正規化済みの値（`csv_import_rows`）を保存する。**一致する担当者の名前**（有効な利用者の表示名と NFKC・前後の空白除去後に一致）は自動で対応づけ、一致しない名前だけを `unmatchedAssignees` にする（無効・匿名化済みの利用者は一致とみなさない）。（`csv.import.validate`。成功は件数・文字コード・ファイル名・SHA-256、失敗はファイル名・SHA-256・エラーの総数と種類。セルの値は入れない）
- 関連：REQ-048、REQ-049、REQ-052、NFR-003、NFR-021。

#### 60. GET /csv-imports/{id}
- 権限：A（取り込みを作った本人のみ。他の管理者・存在しない・UUID でない ID は 404）。レスポンス：200 `ImportSummary`。期限切れ・破棄済みは 409 `IMPORT_EXPIRED`（確定済みは `status: "committed"` と `result`）。**v0.16（SEC-101 ①）：期限を過ぎて定期処理で削除された取り込みは、状態によらず 404**（4.10 の冒頭。確定済みの結果も24時間を過ぎると読めない）。

#### 61. PUT /csv-imports/{id}/assignee-mapping
- 権限：A（本人）。リクエスト：`{ "version": 1, "mappings": [ { "sourceName": "担当者Z", "userId": "uuid" | null } ] }`。`userId`＝登録ユーザーを選ぶ、`null`＝未設定（元の名前をメモに残す。REQ-050）。
- **`mappings` は対応付けの全体を置き換える**（v0.16、実装メモ B-99。PUT の意味）：送らなかった名前は「未指定」に戻る。画面は毎回、一致しない名前の全員分を送る（未選択の名前は送らない＝未指定のまま）。同じ `sourceName` を2回送る・`unmatchedAssignees` にない名前は 400（`mappings[i].sourceName`）。判定の順序：404 → 状態の 409 → 入力の 400 → 版の 409 → 対応付けの検査（400）。
- レスポンス：200 `ImportSummary`（`membersToAdd` を再計算して返す）。
- エラー：400 `VALIDATION_FAILED`（`userId` が無効・匿名化済み、未知の `sourceName`）、**400 `IMPORT_MEMO_OVERFLOW`**（未設定にするとメモが2,000文字を超える行がある。`errors[]` に行・No.。登録ユーザーを選ぶか、CSV を直して再アップロード。切り捨てはしない）、409 `VERSION_CONFLICT`・`IMPORT_EXPIRED`・`IMPORT_ALREADY_COMMITTED`。
- 動作：「未設定」の行のメモに、改行区切りで `移行元の予定担当者：<名前>`／`移行元の実担当者：<名前>`（予定→実の順）を追記する（REQ-050。確定時に行う。メモが空なら追記だけ）。選んだ登録ユーザーが対象プロジェクトのメンバーでなければ `membersToAdd` に出す（**確認画面で管理者が確認する。P-5**）。

#### 62. POST /csv-imports/{id}/commit
- 権限：A（本人）。リクエスト：`{ "version": 2 }`。**再認証（#64）が必須**（v0.3、SEC-007）。確定の同時実行は全体で1本（2本目は 409 `IMPORT_IN_PROGRESS`。SEC-002）。確定中は他の利用者の書き込みが 503 `SERVICE_BUSY` になりうる。
- **同時1本の守り方（v0.16、RV5-004。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：**ECS のタスクをまたいで1本**にする。確定のトランザクションの最初（書き込みの直列化のロック `WRITE_LOCK_KEY` の前）に、取り込み専用のキー `CSV_COMMIT_LOCK_KEY`（共有パッケージの定数。`WRITE_LOCK_KEY` と別の値）で `pg_try_advisory_xact_lock` を取り、取れなければ待たずに 409 `IMPORT_IN_PROGRESS`（何も変えない）。ロックはコミット・ロールバックで外れる。待たない取り方なので、書き込みのロックとの間でデッドロックは起きない（データ編 2.7(3) の例外の注記）。プロセスの中の変数による制限はやめるか、同じタスクの中の早い判定の補助にとどめる（最後の判定は DB のロック）。これで、どのタスクに来ても2本目は 409 になり、画面は 7.13.4 の「ほかの取り込みを処理中です」を出せる。
- 判定の順序（B-100）：404 → 状態の 409 → 入力の 400 → 版の 409 → 対応付けの完了（`IMPORT_MAPPING_INCOMPLETE`）→ メモの上限（`IMPORT_MEMO_OVERFLOW`）→ 確定のトランザクション（専用のロック → 書き込みのロック → …）。
- レスポンス（200）：`CommitImportResponse`（4.10 の冒頭）＝`{ importId, status: "committed", created: { categories, projects, processes, tasks }, addedMembers, excludedExampleRows, createdProjects: [{ id, name }] }`。**`createdProjects`（v0.16、実装メモ B-100）**：新しく作ったプロジェクトの ID と名前（必須。作らなければ `[]`）。画面は［登録したプロジェクトのタスクを見る］を、この ID で `/tasks?project=…` にする（名前で引き直さない。W5-17）。同じ形を `csv_imports.result` に保存し、確定後の #60 の `result` で返す（期限の24時間まで）。互換のある追加。
- エラー：400 `IMPORT_MAPPING_INCOMPLETE`（一致しない名前に指定がない。`errors[]`）・`IMPORT_MEMO_OVERFLOW`、409 `VERSION_CONFLICT`・`IMPORT_EXPIRED`・`IMPORT_ALREADY_COMMITTED`・`IMPORT_STALE`（検査後に状態が削除された、案件名のプロジェクトが新規作成・アーカイブされた、区分が食い違うなど。**0件登録**）。
- 動作（**1トランザクション。失敗したら全体を取り消す**）：書き込みロック → `status = 'validated'` の行を条件付きで取得（二重確定の防止）→ 検査後の変更の再確認（状態名・プロジェクト・区分）→ 区分（なければ追加）→ プロジェクト（なければ作成。**取り込んだ管理者をメンバーにする**）→ 対応づけで増えるメンバーの追加（`membersToAdd`）→ 工程（なければ作成）→ タスク（一括 INSERT。状態は空なら先頭の状態、進捗率は空なら 0、**完了扱いの進捗率 100 の自動設定はしない**、順序キーは各列の末尾にファイルの順）→ 変更履歴（`import`、タスク1件につき1行、`import_id` つき。工程・プロジェクトの作成も）→ 監査ログ → `committed`・一時の行を削除。5,000行で60秒以内（目標10秒）。書き込みロックを確定の間だけ取る（データ編 2.7(3)。他の書き込みを最大数秒待たせる）。（`csv.import.commit`）
- **監査 `csv.import.commit` の `detail`（v0.16、SEC-101 ③。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：**ID と件数だけ**を入れ、**名前は入れない**。`target_type = 'csv_import'`・`target_id = importId`、`detail`：~~`fileSha256`・`fileName`（データ編 2.11 の注記）・`created`（`categories`・`projects`・`processes`・`tasks` の件数）・`addedMembers`（件数）・`excludedExampleRows`・`mappedCount`（登録ユーザーを選んだ名前の数）・`unsetCount`（「未設定」にした名前の数）。`createdProjects` の名前・ID の一覧、担当者名、プロジェクト名、区分名は入れない~~ → **v0.17（RV5-023。実装 B-110 に合わせた。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：`importId`・`fileName`（データ編 2.11 の注記）・`fileSha256`・`created`（`categories`・`projects`・`processes`・`tasks` の件数）・`addedMembers`（件数）・`excludedExampleRows`・**`createdProjectIds`**（新しく作ったプロジェクトの ID の配列。**ID は個人情報ではないので入れる**）・**`mappedAssignees`**（対応付けを指定した一致しない名前の数。登録ユーザーと「未設定」の合計）。`createdProjects` の**名前**、担当者名、プロジェクト名、区分名は入れない（個々のプロジェクト・メンバーは、`createdProjectIds` と同じトランザクションの `project.create`・`project.member.add` の監査で ID で追える）。失敗（`failure`）は `reasonCode`（`AppError` ならその `code`、それ以外は `INTERNAL`）と `fileSha256`・`fileName` だけ。
- 関連：REQ-048、REQ-049、REQ-050、REQ-052、NFR-003、NFR-021。

#### 63. DELETE /csv-imports/{id}
- 権限：A（本人）。レスポンス：204（`discarded`。一時の行を削除）。確定済みは 409 `IMPORT_ALREADY_COMMITTED`。破棄済みへの再度の破棄は 204（冪等。B-99）。期限を過ぎて削除された取り込みは 404（v0.16、SEC-101 ①）。

## 5. CSV の仕様（DES-062・DES-063・DES-064・DES-066）

### 5.1 出力の列（REQ-047・REQ-051、要件 6.2）

「型」の **文字列** の列は CSV インジェクション対策（5.2）の対象。数値・日付・日時の列は、サーバーが型から生成する固定の形式のため対象外（`-4.50` のような負の数が正しく数値として残る）。

| # | 見出し | 内容 | 型 | 形式 |
|---|--------|------|----|------|
| 1 | No. | 出力した行の1からの連番 | 数値 | 整数（取り込み時は読み飛ばす） |
| 2 | 案件区分 | プロジェクトの区分名 | 文字列 | |
| 3 | 案件名 | プロジェクト名 | 文字列 | |
| 4 | タスク | タスク名 | 文字列 | |
| 5 | 進捗ステータス | 状態名 | 文字列 | |
| 6 | 予定納期 | 予定終了日 | 日付 | `yyyy-mm-dd` |
| 7 | 予定工数(h) | 予定工数 | 数値 | 小数2桁（未入力は空） |
| 8 | 予定担当者 | 表示名 | 文字列 | |
| 9 | 実担当者 | 表示名 | 文字列 | |
| 10 | 開始日時 | 実績開始日時 | 日時 | `yyyy-mm-dd hh:mm`（日本時間） |
| 11 | 終了日時 | 実績終了日時 | 日時 | 同上 |
| 12 | 実工数(h) | 実工数 | 数値 | 小数2桁 |
| 13 | 予実差異工数(h) | 計算値 | 数値 | 小数2桁（`-4.50`・`1.50`・`0.00`。どちらかが未入力なら空） |
| 14 | 工程 | 工程名 | 文字列 | 工程なしは空 |
| 15 | 予定開始日 | | 日付 | `yyyy-mm-dd` |
| 16 | 進捗率 | | 数値 | 整数 |
| 17 | メモ | | 文字列 | 改行は LF（引用符の中） |
| 18 | タスクID | タスクの UUID | 数値でない固定形式 | UUID（取り込み時は読み飛ばす） |
| 19 | 最終更新者 | 表示名 | 文字列 | 取り込み時は読み飛ばす |
| 20 | 最終更新日時 | | 日時 | `yyyy-mm-dd hh:mm`（取り込み時は読み飛ばす） |

- 1〜13列は今の Excel のタスク一覧と同じ見出し・並び（REQ-047）。14〜20列は要件 6.2 のとおり。未入力は空（`""`）。

### 5.2 CSV インジェクション対策（DES-064）

> **状態（v0.3）：案 A を security-auditor が了承（`docs/05_review/レビュー記録_設計セキュリティ.md` 3.2）。条件の SEC-008（危険文字の集合の拡張）を 5.2.4(1)〜(3) に反映して確定。** 論点 5.2.5 の回答は 5.2.6。

#### 5.2.1 脅威
Excel などの表計算ソフトは、CSV を開いたとき、セルの先頭が `=`・`+`・`-`・`@`（さらにタブ `\t`・復帰 `\r`）の文字列を **数式** として評価する。ダブルクォートで囲んでも防げない。悪意のある利用者がタスク名・メモ・プロジェクト名などに `=HYPERLINK(…)` や DDE の文字列（`=cmd|' /C …'!A0` など）を保存し、別の利用者（管理者や閲覧者）が **CSV 出力を Excel で開く** と、情報の外部送信や任意のコマンドの実行の誘導（警告ダイアログの許可が前提）が起きうる。
- 守る対象：**出力した CSV を Excel で開く人**。画面（React が自動でエスケープする）と JSON は対象外。
- 担当者名（表示名）・状態名・区分名・工程名・プロジェクト名など、管理者だけが設定できる項目も、攻撃者が管理者権限を得た場合や誤入力に備えて同じく対象にする（出力する文字列の列は例外なく対象）。

#### 5.2.2 満たす条件（制約）
1. **往復互換（REQ-051）**：出力した CSV をそのまま取り込むと、全項目が出力元と一致する。
2. **移行データの一致（NFR-021）**：今の Excel から取り込んだ値が、一致率100%で保存される。保存する値を勝手に変えない（`-` や `+` で始まる実際のタスク名「- 保留」「+α 対応」などを拒否・書き換えしない）。
3. Excel で開いたとき、式として評価されない。
4. 数値・日付の列（`予実差異` の負の数を含む）は Excel で数値・日付として扱える。

#### 5.2.3 検討した案

| 案 | 内容 | 往復互換 | 移行の一致 | 安全性 | 判断 |
|----|------|:-------:|:--------:|:------:|------|
| A | **出力時に、危険な先頭文字の値の先頭へ `'`（アポストロフィ）を1つ付け、取り込み時に同じ規則の逆変換で外す**（保存する値は変えない） | ○（下記の可逆性） | ○（外部由来の値は変えない） | ○ | **採用** |
| B | 取り込み・登録の時点で、危険な先頭文字の値を拒否または書き換える（入力の制限） | ○ | **×**（Excel の既存データの「- 保留」などが取り込めない／値が変わる。NFR-021 に反する） | ○（出力は安全） | 不採用 |
| C | 出力時にだけ `'` を付け、取り込みでは外さない | **×**（往復で値が変わる。REQ-051 に反する） | ○ | ○ | 不採用 |
| D | 出力で先頭に空白（半角スペース・タブ）を付ける | ×（外す規則が曖昧） | ○ | △（Excel の挙動に依存、タブ自体が危険文字） | 不採用 |
| E | 出力時の CSV を安全にするオプション（`?escape=on／off`）を設け、既定を on にする | ○（off のとき） | ○ | △（off を選べること自体が弱点。利用者が誤って off で開く／攻撃者が off を促す余地） | 不採用（A の単一の動作にして利用者の選択を求めない） |

#### 5.2.4 採用案（案 A）の仕様

**(1) 対象の文字と列**
- 危険な先頭文字の集合 `T` ＝ `=`、`+`、`-`、`@`、`TAB`（U+0009）、`CR`（U+000D）、**全角の `＝`（U+FF1D）・`＋`（U+FF0B）・`－`（U+FF0D）・`＠`（U+FF20）、`−`（U+2212）**（v0.3、SEC-008）。
- 先頭に置かれうる「空白類・見えない文字」の集合 `W` ＝ Unicode の `White_Space`、`U+200B`〜`U+200D`（ゼロ幅空白・ゼロ幅非接合子・ゼロ幅接合子）、`U+2060`（単語結合子）、`U+FEFF`（BOM）。`W` の後に `T` が続く値も対象にする（v0.3、SEC-008。保存前の空白除去は `trim()` で `U+200B` などを除かないため）。
- 対象の列は、5.1 の「文字列」の列（案件区分・案件名・タスク・進捗ステータス・予定担当者・実担当者・工程・メモ・最終更新者）。**数値・日付・日時・UUID の列は対象外**（サーバーが型から生成する固定の形式で、利用者の文字列が入らない。負の数 `-4.50` に `'` を付けると数値でなくなり REQ-015・REQ-057 を損なう）。列ごとに「文字列」「型付き」を宣言する表（`csvColumns.ts`）を持ち、文字列の列はこの表で自動的に対象になる（追加した列の付け忘れを防ぐ）。

**(2) 出力のエスケープ `E(v)`（保存値 → CSV の文字列）**
- `v` が正規表現 `^'*[W]*[T]`（先頭に0個以上の `'`、0個以上の `W` の文字、その後に `T` の文字。実装例：`/^'*[\p{White_Space}​-‍⁠﻿]*[=+\-@\t\r＝＋－＠−]/u`）に一致するとき、`E(v) = "'" + v`。それ以外は `E(v) = v`（v0.3 で `W` と `T` を拡張）。
- 例（追加）：`＝SUM(A1)` → `'＝SUM(A1)`、`​=1+1` → `'​=1+1`、`−5`（U+2212、文字列の列の値）→ `'−5`。
- 例：`=1+1` → `'=1+1`、`-保留` → `'-保留`、`'=x`（利用者が実際に書いた先頭の `'`）→ `''=x`、`a=b` → `a=b`（先頭でないので変えない）、`'abc` → `'abc`（`T` が続かないので変えない）。

**(3) 取り込みの逆変換 `U(s)`（CSV の文字列 → 保存値）**
- `s` が正規表現 `^'+[W]*[T]`（`E` と同じ `W`・`T`）に一致するとき、`U(s) = s` の **先頭の `'` を1つ外した値**。それ以外は `U(s) = s`。`E`・`U` は同じ定数（共有パッケージ）を使い、別々に定義しない。
- 取り込み（5.3 の前処理：前後の空白除去の後）の **文字列の列** にだけ適用する（見出し・数値・日付には適用しない）。

**(4) 可逆性の証明（往復互換 REQ-051）**
任意の文字列 `v` で `U(E(v)) = v`。
- `v` が `^'*[W]*[T]` に一致する場合：`E(v) = "'" + v` は `^'+[W]*[T]` に一致する（`v` の先頭の `'` が0個でも `"'"` が1つ付くので1個以上）。`U` はその先頭の `'` を1つ外し `v` に戻る。
- `v` が一致しない場合：`E(v) = v`。このとき `v` は `^'+[W]*[T]` にも一致しない（`^'+[W]*[T]` に一致する文字列は `^'*[W]*[T]` にも一致するため）ので `U(v) = v`。∎（`W`・`T` の中身によらず成り立つ。`'` が `W`・`T` に含まれないことだけが条件）
- 保存前の値は前後の空白を除去済み（データ編 2.1）なので、`T` に含まれる `TAB`・`CR` は先頭の空白として除去され、実際には `=`・`+`・`-`・`@` が主な対象になる（`TAB`・`CR` は多層の防御として残す）。

**(5) 移行（NFR-021）への影響**
- 今の Excel のセルは、先頭が `=` の文字列は数式として評価され、CSV には **計算結果の値** が書かれる（数式文字列は出てこない）。先頭が `+`・`-`・`@` の文字列（「- 保留」「@担当」など）は、CSV にそのまま書かれ、取り込みでは `U` が何も変えず（`'` で始まらないため）**値は一致する**。
- 値が変わるのは「CSV のセルが `'` で始まり、直後が `T` の文字」のときだけ（例：セルの内容が実際に `'=x`）。Excel で先頭に `'` を入力するとセルの書式の印になり内容には入らないため、まれ。**取り込みの検査で該当する件数を数え、確認画面に警告 `LEADING_APOSTROPHE_REMOVED`（件数）として示す**（黙って変えない）。
- 確認画面には、取り込む値のうち `T` で始まる件数も `FORMULA_LIKE_VALUES` として示す（出力すると先頭に `'` が付く旨。利用者への説明。5.2.5 の論点 1）。
- **NFR-021 の測定方法の確認が必要**：要件の測定は「取り込み前の CSV と、取り込み後に REQ-047 で出力した CSV の B〜M列を突き合わせる」。出力 CSV には `T` で始まる文字列に `'` が付くため、**単純な文字列の比較では不一致になる**。突き合わせは「出力 CSV の文字列の列に `U` を適用してから比較する」（または移行元に `T` で始まる値がないことを事前に確認する）と定義する。これは受入の測定方法の解釈にあたるため PMO・発注者に確認する（8章）。
- **比べ方の規則（v0.16、RV5-003。暫定。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕。発注者の確認待ち＝`設計整合性チェック.md` C-05 の続き）**：Excel の CSV は日付が `2026/9/30`、工数が `8`、差異が `-0.5`、日時が `2026/9/15 9:00` のように書かれ、出力は `2026-09-30`・`8.00`・`-0.50`・`2026-09-15 09:00` になるため、**文字列のまま比べると必ず不一致になる**。そこで次の規則で比べる。
  - **日付・日時・工数・予実差異は、値として比べる**：日付（予定納期）は 5.3 の日付の規則で両方を暦日に直して比べる（シリアル値も同じ日なら一致）。日時（開始日時・終了日時）は 5.3 の日時の規則で両方を日本時間の分の精度に直して比べる。工数（予定工数・実工数）と予実差異は、両方を10進数として比べる（`8` と `8.00`、`-0.5` と `-0.50` は一致。浮動小数点に変換しない）。空どうしは一致。
  - **文字列の列（案件区分・案件名・タスク・進捗ステータス・予定担当者・実担当者）は、出力側に `U` をかけてから比べる**。両方に取り込みと同じ前後の空白除去（全角空白を含む）をしてから、完全一致で比べる。
  - 取り込みで値が決まる列の期待値：進捗ステータスが空の行は「検査の時点の先頭の状態名」（5.3）と比べる。担当者は、自動で一致した名前（NFKC・空白除去で表示名と一致）はその利用者の表示名、確認画面で登録ユーザーを選んだ名前はその表示名、「未設定」にした名前は空（元の名前はメモに `移行元の…担当者：` で残ること）と比べる。
  - 対象の行：記入例の行・空行（5.3 前処理 4）を除いた行を、元のファイルの順と出力の No. の順で対応させる（出力は登録順＝ファイルの行の順。#58 の既定の並び）。
  - 予実差異：元の M 列と、出力の M 列を数値で比べる。**元の M 列が Excel の式の結果で、予定工数・実工数の一方が空なのに値が入っている行**（例：`=L-G` で実工数が空のとき `-8`）は、本システムでは空になる（REQ-015）ため一致しない。この行は不一致として件数を報告し、扱い（不一致から除くか）を発注者に確かめる。

**(6) Excel で見たときの見え方**
- Excel は CSV を開くとき、先頭の `'` を書式の印として解釈せず **文字としてそのまま表示する**（セルに `'=1+1` と見える）。値は式にならない。利用者が出力ファイルを Excel で編集して CSV で保存し直しても `'` は文字として残るため、取り込みで `U` により復元される。この見え方を CSV 形式の説明書（DES-032）に書く。

**(7) ほかの出力**
- CSV はこの1か所だけ（基本設計 5.7）。画面は React の自動エスケープ（`dangerouslySetInnerHTML` の禁止。Lint）。JSON は式の文脈を持たない。監査ログ・履歴の画面表示も同じ。

**(8) 試験（必須）**
- `E`・`U` の単体試験（~~`fast-check` による~~ **v0.17（RV5-023・B-114）：固定の種の疑似乱数で生成した20,000件の** 任意の文字列〔先頭の `'` の連続・全角・改行・絵文字・空文字を含む〕で `U(E(v)) = v`。種が固定なので失敗は再現できる。`fast-check` は依存に加えない）。
- **実機の確認（v0.3、SEC-008）**：出力 CSV を Windows 日本語版の Microsoft 365 Excel・Mac 版 Excel・LibreOffice Calc で開き、全角記号・見えない文字の後の `=` を含む値が式として評価されないこと、`'` が文字として見えることを確かめる（qa-engineer の試験項目）。
- 結合試験：危険な先頭文字の値（`=1+1`、`-保留`、`+α`、`@x`、`'=x`、`''=x`、`\t=x`、`＝SUM(A1)`、`＋1`、`－1`、`＠x`、`−5`、`​=1+1`、`⁠=x`）を含むタスクを登録 → 出力 → 文字列の列に危険な先頭文字で始まるセルが **ないこと**（出力 CSV を解析して全セルを検査。数値・日付の列を除く）→ 取り込み（別の環境）→ 全項目が一致。
- 型付きの列に利用者の文字列が入らないことの試験（列の定義表の網羅検査）。

#### 5.2.5 security-auditor に確認したい論点
1. **全角の `＝`・`＋`・`－`・`＠` や、先頭の空白・全角空白の後に続く `=`** は Excel（日本語環境）で式として評価されるか。**評価される場合は `T` に加える**（可逆性の証明は集合を増やしても同じ）。現案は OWASP の集合に合わせた（`=`・`+`・`-`・`@`・`TAB`・`CR`）。
2. 先頭の `'` を **文字として見せる** 方式（Excel で `'` が見える）で、利用者への説明（CSV 形式の説明書・確認画面の警告）として十分か。見えない方式（タブ付加など）は挙動が環境に依存するため採らなかった。
3. 数値・日付の列を対象外とする判断（サーバーが型から生成。`-4.50` が負の数として残る）。CSV インジェクションの自動検査ツールは先頭が `-` のセルを指摘することがあるが、数値のため問題ないと判断した。
4. **外部由来の値の扱い**：取り込みで受け取った `=…` などの先頭の値は **そのまま保存** し、出力時にだけ無害化する（保存データを書き換えない）。取り込み時に拒否しない判断（NFR-021 優先）は妥当か。
5. 逆変換 `U` が、攻撃者が用意した CSV（`'=…` で始まるセル）を取り込んで `=…` を保存させても、出力時に `E` で再び無害化されるため問題ないという整理でよいか。
6. 監査ログ（`csv.export`）の記録で足りるか。出力の権限を閲覧者に与えている（4.1）ため、持ち出しの抑止として他の統制（出力件数の制限など）が必要か。

#### 5.2.6 security-auditor の回答と確定（v0.3）

| 論点 | 回答（レビュー記録 3.2） | 確定 |
|------|----------------------|------|
| 1 全角・見えない文字 | `T` に全角 `＝＋－＠` と `U+2212` を加え、先頭の見えない文字の後も対象 | 5.2.4(1)〜(3) に反映（SEC-008） |
| 2 `'` が見える方式 | 十分。説明書と出力画面の注記で足りる | 画面の CSV 出力の近くに「記号で始まる値には先頭に ' が付きます」を表示 |
| 3 数値・日付の列は対象外 | 妥当（列の定義表の網羅試験で担保） | そのまま |
| 4 取り込みで拒否しない | 妥当（出力エンコードの原則）。条件は出力経路を1か所に限ること | 制作で対応：SEC-022（エスケープは出力の共通関数1か所だけ。他の出力経路を作るときの必須事項として 9章に記載） |
| 5 `'=…` の CSV の取り込み | 問題ない | そのまま |
| 6 閲覧者の出力の統制 | 監査ログで足りる。追加するなら大量出力のアラートと回数制限 | 監査ログ＋制作で対応：SEC-006（1日の出力回数・件数のしきい値アラート）・SEC-003（利用者ごとの同時1本・分あたりの回数制限）。出力の禁止はしない |

- **NFR-021 の測定方法（発注者確認 C-05）の推奨**：「出力 CSV の文字列の列に `U` を適用してから元の CSV と比べる」を推奨として確定する。security-auditor が案 A を了承し、`U(E(v)) = v` の証明が `T` の拡張後も成り立つため、保存値は移行元と一致し、差は出力時の印（`'`）だけになる。

### 5.3 取り込みの変換規則（DES-066）

要件 6.1・基本設計 5.7 の方針を、列ごとに具体化する。

**検査の実行環境（v0.17、SEC-104 ⑤）**：以下の前処理と列ごとの変換は、#59 の **作業用スレッド** の中で行う（4.10 #59「検査の実行の仕方」）。10秒で強制停止、スレッドのヒープの上限 256MB、スレッドの `env: {}`、全体の同時数の上限は設けない（同じ利用者は同時1本）。

**前処理**
1. **文字コード**：先頭が UTF-8 の BOM → UTF-8（BOM を除く）。なければ UTF-8 として厳密にデコード（不正な並びがあれば失敗）→ 失敗なら Shift_JIS（CP932）で読み直す。どちらでも読めない・NUL 文字を含む・Excel のファイル（先頭 `PK`・OLE）は `CSV_FILE_UNREADABLE` / `CSV_FILE_TYPE_UNSUPPORTED`。**v0.16（実装メモ B-95）：デコードは Node 組み込みの `TextDecoder`（UTF-8 は `new TextDecoder('utf-8', { fatal: true })`、Shift_JIS は `new TextDecoder('shift_jis', { fatal: true })`）を使い、`iconv-lite` は本番の依存にしない**（iconv-lite は不正な並びを黙って U+FFFD にするため「読めなければ失敗」を厳密にできない）。WHATWG の Shift_JIS は Windows-31J の拡張（丸数字・㈱など）を含む。実行環境の Node は full-icu であること（公式の Node 24 のイメージは full-icu。CP932 の文字の単体試験で CI が検知する）。判定の順序：`PK`・OLE → NUL → BOM → 厳密な UTF-8 → 厳密な Shift_JIS。
2. **解析**：RFC 4180 相当（`csv-parse`）。コンマ区切り、ダブルクォートの囲みと `""` のエスケープ、セルの中の改行。改行は CRLF・LF・CR を受け付ける（v0.16、B-96 ①：解析の前に改行を LF にそろえる）。**セルの中の改行は LF に統一**（CRLF の中身も LF）。行番号は **先頭からのレコード番号**（セルの中の改行は数えない＝Excel の行番号。空行も1件に数える。B-96 ②）。**1行の列の数は200まで**（v0.16、SEC-097 ①。解析の中で超えた時点で打ち切り、ファイル全体の `CSV_TOO_MANY_COLUMNS`）。
3. **見出し行**：「案件名」と「タスク」の両方を含む最初のレコード（**先頭100レコードまで**。B-96 ⑤。見つからなければ `CSV_HEADER_NOT_FOUND`）。それより上は読み飛ばす。見出しの照合表（正規化した名前 → 列）はモジュールを読み込むときに1回だけ作る（SEC-097 ③）。見出しは前後の空白を除き NFKC 正規化して照合（`No.`/`No`、`予定工数(h)`/`予定工数`、`実工数(h)`/`実工数`、`予実差異工数(h)`/`予実差異工数` は別名）。列の順序は問わない。知らない見出しは `unknownColumns` に入れて読み飛ばす（**v0.17 で確定（RV5-017・SEC-100・B-103 ②）**：重複を除き、**50件・1件100文字**まで。受け付けない文字〔1行の項目の集合と改行〕は **U+FFFD に置き換えた表示用の名前**。総数は **`unknownColumnCount`**。4.10 の `unknownColumns` の項）。trim の後で64文字を超える見出しは NFKC をかけずに知らない見出しとする（SEC-097 ③）。必須の見出し（案件区分・案件名・タスク）がなければ `CSV_REQUIRED_COLUMN_MISSING`、同じ列が重複すれば `CSV_DUPLICATE_COLUMN`。
4. **データ行**：見出しより下。~~全列が空の行~~ **取り込む列（5.3 の表で取り込み先のある列）がすべて空の行**は読み飛ばす（行数に数えない）。**v0.16（実装メモ B-96 ③。PMO の決定〔発注者の一任により、発注者に代わって決定。2026-11-17〕）**：`No.` だけ・予実差異だけ・未知の列だけに値がある行も空行とする（Excel の下書きの行番号や計算列のせいで、空の行がすべて必須のエラーになるのを避ける）。見出しより右の余分な列は、値があるときだけ `CSV_ROW_COLUMN_COUNT`（B-96 ④）。`No.` が `0` で案件名が `（記入例）` または `(記入例)` で始まる行は **記入例の行**として除外し、`excludedExampleRows` に数える。データ行は **5,000行以下**（空行・記入例を含む）。
5. **値の整形**：文字列の列は前後の空白（全角空白を含む）を除去 → **`U` の逆変換（5.2.4）** → 制御文字（LF 以外）の検査（**v0.9、SEC-069：画面・API の入力と同じ「受け付けない文字」の集合〔データ編 2.12(1)〕を使う**。1行の列は1行の項目の集合、メモの列は複数行の項目の集合〔v0.10〕）。**1行の列（案件区分・案件名・タスク・進捗ステータス・担当者・工程）はセルの中の改行（LF）も拒否**し、改行を許すのはメモだけ（v0.5、RV0-007・データ編 J-10。どちらも `TEXT_INVALID_CHAR`。値を変えて取り込まない）。数値・日付の列は NFKC 正規化（全角数字を半角に）して前後の空白を除去。

**列ごとの変換**

| 見出し | 取り込み先 | 規則 | エラーコード（5.4） |
|--------|-----------|------|-------------------|
| No. | （取り込まない） | エラー一覧の行の識別に使うだけ | ― |
| 案件区分 | プロジェクトの区分 | 必須、50文字以内。区分がなければ作る（確認画面に表示。U-16）。**同じ案件名で案件区分が違う行（ファイル内、または既存のプロジェクトの区分と違う）はエラー** | `REQUIRED`・`TOO_LONG`・`PROJECT_CATEGORY_CONFLICT` |
| 案件名 | プロジェクト | 必須、100文字以内。既存と一致（前後の空白を除いた完全一致）ならそのプロジェクト、なければ作る（REQ-052）。**アーカイブ中のプロジェクトへはエラー** | `REQUIRED`・`TOO_LONG`・`PROJECT_ARCHIVED_TARGET` |
| タスク | タスク名 | 必須、100文字以内 | `REQUIRED`・`TOO_LONG` |
| 進捗ステータス | 状態 | **状態が空の行は検査の時点の先頭の状態**（v0.16 で追記、v0.17 で確定。RV5-017・B-114：検査のときの先頭の状態の **名前** を行に保存し、確定のときはその名前で引く。確定までに状態の並びが変わっても検査の時点のもの。その状態が削除されていれば確定は `IMPORT_STALE`）。設定済みの状態名（有効なもの）と完全一致 | `STATUS_UNKNOWN` |
| 予定納期 | 予定終了日 | 日付（下記） | `DATE_INVALID`・`DATE_NO_YEAR`・`DATE_OUT_OF_RANGE` |
| 予定開始日 | 予定開始日 | 同上。予定終了日があれば開始 ≤ 終了 | 同上・`DATE_ORDER` |
| 予定工数(h)・実工数(h) | 予定工数・実工数 | 空＝未入力。10進数として **厳密に**（浮動小数点に変換しない）。0以上999.99以下、小数第2位まで | `HOURS_INVALID`・`HOURS_RANGE`・`HOURS_SCALE` |
| 予定担当者・実担当者 | 担当者 | 空＝未設定。100文字以内。有効な利用者の表示名（NFKC・空白除去後に完全一致）なら自動で対応づけ。一致しない名前は確認画面で指定（REQ-050）。**メンバーでなければ追加の対象（P-5）** | `TOO_LONG` |
| 開始日時・終了日時 | 実績開始日時・実績終了日時 | 日時（下記）。範囲は日本時間で 2000-01-01 00:00〜2099-12-31 23:59（v0.5 で API の入力と DB の CHECK にもそろえた。データ編 J-8）。両方あれば開始 ≤ 終了 | `DATETIME_INVALID`・`DATE_NO_YEAR`・`DATE_OUT_OF_RANGE`・`DATETIME_ORDER` |
| 予実差異工数(h) | （取り込まない） | 読み飛ばす。システムが計算（REQ-015） | ― |
| 工程 | 工程 | 空＝工程なし。100文字以内。なければそのプロジェクトに作る | `TOO_LONG` |
| 進捗率 | 進捗率 | 空＝0。0〜100の整数 | `PROGRESS_INVALID` |
| メモ | メモ | 2,000文字以内（担当者名の追記前） | `TOO_LONG` |
| タスクID・最終更新者・最終更新日時 | （取り込まない） | 読み飛ばす | ― |

**日付（予定納期・予定開始日）**：次のいずれか。
- `yyyy/m/d`、`yyyy-m-d`、`yyyy-mm-dd`（年は4桁。月日は1〜2桁）。
- **Excel の日付シリアル値**：整数または小数（1900年方式。`1899-12-30` を起点とする日数。`46295` ＝ 2026-09-30）。小数部は無視する。`61` 未満は 1900-02-29 問題があるため `DATE_OUT_OF_RANGE`。
- 年を含まない形（`9/30`・`9-30`）は `DATE_NO_YEAR`（U-19。メッセージに「Excel の日付セルの表示形式を年を含む形に変えて保存し直してください」）。実在しない日付（`2026/13/40`）は `DATE_INVALID`。範囲は 2000-01-01〜2099-12-31（データ編 J-1）。

**日時（開始日時・終了日時）**：次のいずれか。タイムゾーンは日本時間として扱う（オフセット・`Z` は受け付けない）。
- `yyyy/m/d h:mm`、`yyyy-mm-dd hh:mm`、`yyyy-mm-ddThh:mm`（秒 `:ss` は付いていてもよいが `00` のみ。`00` 以外は `DATETIME_INVALID`）。
- 日付だけ（`yyyy/m/d`・`yyyy-mm-dd`）→ 00:00。
- **Excel の日時シリアル値**：`46280.375` ＝ 2026-09-15 9:00。小数部を時刻にして **最も近い分に丸める**（浮動小数点の誤差〔`…59.99秒`〕の吸収。データ編 J-7）。
- 年を含まないものは `DATE_NO_YEAR`。

### 5.4 CSV のエラー（行ごと）のコードと文言

`errors[]` の `message` は「`{row}行目（No.{no}）：{項目}{理由}`」の形で作る（REQ-049 の例のとおり）。`No.` が空の行は「`{row}行目：{項目}{理由}`」。`row` が `null` のファイル全体の問題は理由だけ。**v0.16（W5-6・W5-12 ⑤）：`message` の形は変えない**（API だけを見る利用・読み上げでも行が分かるように）。表で行・No. を別の列に出す画面は、先頭の「`{row}行目（No.{no}）：`」または「`{row}行目：`」が**同じエラーの `row`・`no` と一致するときだけ**取り除いて表示する（形が違えばそのまま出す。画面編 7.13.3）。
- **件数の上限（v0.16）**：`errors[]` は先頭から5,000件まで。総数は problem の拡張 `errorCount`、切り詰めは `errorsTruncated`（#59）。`hint`（直し方）は、下の理由の文言のうち「〜してください」の部分、または Excel での直し方（例：日付セルの表示形式）を短く入れる（文言の最終稿は画面 7.13.3 の例と合わせる。v0.2）。

| code | 理由の文言（項目の後ろに続く） |
|------|----------------------------|
| `REQUIRED` | が空です（必須です） |
| `TOO_LONG` | が長すぎます（{n}文字以内） |
| `DATE_INVALID` | の形式が不正です（例：2026/9/30、2026-09-30、Excel の日付） |
| `DATE_NO_YEAR` | に年がありません。Excel の日付セルの表示形式を年を含む形に変えて保存し直してください |
| `DATE_OUT_OF_RANGE` | が範囲外です（2000〜2099年） |
| `DATE_ORDER` | は予定開始日以後の日付にしてください |
| `DATETIME_INVALID` | の形式が不正です（例：2026/9/15 9:00、2026-09-15 09:00） |
| `DATETIME_ORDER` | は開始日時以後にしてください |
| `HOURS_INVALID` | が数値ではありません |
| `HOURS_RANGE` | は0以上999.99以下にしてください |
| `HOURS_SCALE` | は小数第2位までです |
| `PROGRESS_INVALID` | は0〜100の整数にしてください |
| `STATUS_UNKNOWN` | が設定にない値です（設定済み：未対応、対応中、…） |
| `PROJECT_CATEGORY_CONFLICT` | 同じ案件名で案件区分が異なります（{行}行目は「{区分}」／既存のプロジェクトの区分は「{区分}」） |
| `PROJECT_ARCHIVED_TARGET` | の案件名のプロジェクトはアーカイブ中のため取り込めません |
| `CSV_ROW_COLUMN_COUNT` | 列の数が見出しより多いです |
| `CSV_HEADER_NOT_FOUND`（行なし） | 見出し行（「案件名」と「タスク」を含む行）が見つかりません。区切りがコンマか確認してください |
| `CSV_REQUIRED_COLUMN_MISSING`（行なし） | 必須の見出し（案件区分・案件名・タスク）がありません |
| `CSV_DUPLICATE_COLUMN`（行なし） | 同じ見出しの列が複数あります |
| `CSV_FILE_UNREADABLE`（行なし） | 文字コードを判定できません（UTF-8 または Shift_JIS の CSV を指定してください） |
| `CSV_FILE_TYPE_UNSUPPORTED`（行なし） | Excel ファイル（.xlsx）は取り込めません。CSV で保存してから指定してください |
| `CSV_TOO_MANY_ROWS`（行なし） | データ行が5,000行を超えています |
| `CSV_MALFORMED`（行なし／行あり） | CSV の形式が不正です（引用符が閉じていないなど） |
| `CSV_TIMEOUT`（行なし。v0.16、B-96 ⑨） | 解析に時間がかかりすぎました。行数を減らして分けて取り込んでください（10秒の上限。見出し探し・データ行の途中でも100レコードごとに判定） |
| `CSV_TOO_MANY_COLUMNS`（行なし。v0.16、SEC-097 ①） | 列の数が多すぎます（1行に200列まで）。取り込む列（タスク一覧の見出しの列）だけを残して保存し直してください。（v0.17：コード名・200列の上限は実装 B-103 ①と一致し確定。空のセルだけの余分な列も200列に数える〔RV5-026〕） |
| `TEXT_INVALID_CHAR`（v0.5。v0.9 で文字の集合を SEC-069 に合わせた） | に使えない文字（セルの中の改行・制御文字・見えない文字〔文字の向きを変える記号・幅のない文字など〕）が含まれています。改行を除いて1行にし、見えない文字を消してください（改行を使えるのはメモだけです） |

### 5.5 往復互換と移行の一致の確認方法

| # | 試験 | 内容 | 合格基準 |
|---|------|------|---------|
| 1 | 往復（REQ-051） | 全項目（工程・予定開始日・メモ〔改行・コンマ・引用符・絵文字〕・進捗率・危険な先頭文字の値を含む）を入れたタスク5件以上を作り、出力 → 別の環境（同名のプロジェクトがない）へ取り込み → API で全項目を比較 | 全項目が一致（ID・登録者・更新日時・並び順を除く） |
| 2 | 往復の網羅（性質試験） | 任意のタスクの値（~~`fast-check`~~ v0.17：固定の種の疑似乱数で生成。B-114）で 1 を繰り返す。`E`・`U` の可逆性（20,000件） | 不一致 0 |
| 3 | 移行（REQ-048・NFR-021） | 13列の CSV（記入例の行つき。工数・終了日時・進捗ステータスが空の行、予定工数か実工数の一方だけの行を含む）を **Shift_JIS（CP932）と UTF-8（BOM あり）の両方** で取り込み → 出力 → B〜M列を比較。**v0.16（RV5-003）：Excel の形の値（`2026/9/30`・シリアル値の日付・`8`・`-0.5`・`2026/9/15 9:00`）を含む13列のファイルから始める DB 試験にする**（取り込み → 確定 → #58 で出力 → 比較。本システムが出力した20列の CSV から始める往復の試験〔#1〕とは別） | 記入例を除き件数・値の不一致が 0。**比べ方は 5.2.4(5) の「比べ方の規則」（暫定。発注者の確認待ち）**：日付・日時・工数・予実差異は値として、文字列の列は出力側に `U` をかけてから比べる。予実差異は元の M 列と数値で一致 |
| 4 | 日付・日時 | `yyyy/m/d`・`yyyy-mm-dd`・シリアル値（`46295`＝2026-09-30、`46280.375`＝2026-09-15 9:00）・年なし（エラー）・`2026/13/40`（エラー） | 期待どおり。エラーは行番号・No.・理由つき |
| 5 | 工数 | `1.33`・`999.99`・`0` は保存、`1.333`・`1000`・`-1` はエラー。`G`・`L` の一方だけの行 | 厳密な10進数。差異は一方が空なら空 |
| 6 | 全件か0件（REQ-049） | 3行目の日付不正・5行目の状態名不明・6行目の工数 `1.333` のファイル | 0件登録。3件のエラーが行番号・No.・理由つきで返る。直せば全件が登録される |
| 7 | 担当者の対応付け（REQ-050） | 一致しない名前「担当者Z」を「未設定」にして取り込み／登録ユーザーを選んで取り込み | 前者は空で登録されメモに `移行元の予定担当者：担当者Z`。後者はそのユーザー。メモが2,000文字を超える行は `IMPORT_MEMO_OVERFLOW` |
| 8 | 案件名の対応（REQ-052） | 案件名3種類（うち1つは既存と同じ）／同じ案件名で区分が違う | 既存へ入り、残りは新規作成され区分が入る。区分が違うとエラー。取り込んだ管理者が新規プロジェクトのメンバーになる |
| 9 | 性能（NFR-003） | 5,000行の取り込み（検査＋確定）・出力を各3回 | 取り込み60秒以内（目標10秒）、出力10秒以内 |
| 10 | 検査の同時実行（v0.17、SEC-104 ①。**stg の前の性能確認**） | 本番と同じ大きさの ECS のタスクで、#59 に5MB・最悪の入力（列の多い行・大きな1セル・知らない見出しの多いファイルなど）を2〜3本同時に送り、その間に他の API を呼ぶ | 他の API の p95 とタスクのメモリの最大値を記録する（NFR-001・NFR-004 の範囲か）。正しい5,000行の検査が10秒以内。結果は PMO が見て、タスクごとの同時数の上限の要否を決める |

## 6. 要件対応表（API と、データ編を合わせた全体）

「DES（データ）」は `詳細設計_データ.md` の DES、「DES（API）」は本書の DES。基本設計 5.2・5.3 の対応表の DES は、そのまま親として維持される。

| REQ | DES（API） | DES（データ） | 実現の要点 |
|-----|-----------|-------------|-----------|
| REQ-001 | DES-054 | DES-037 | `POST /auth/login`（誤りの理由を区別しない） |
| REQ-002 | DES-054 | DES-037 | `POST /auth/logout`・`no-store` |
| REQ-003 | DES-055 | DES-037 | `POST /users`（自己登録の入口なし。重複は 409） |
| REQ-004 | DES-055 | DES-037、DES-045 | 無効化・再有効化。履歴・担当者欄に表示名が残る。名簿は `isActive` |
| REQ-005 | DES-053 | DES-049 | 認可マトリクスの全セル。自動試験 |
| REQ-006 | DES-054、DES-053 | DES-037、DES-050 | `password_change_required` の共通制限。`POST /auth/password` |
| REQ-007 | DES-056 | DES-038 | プロジェクトの作成・編集 |
| REQ-008 | DES-056、DES-053 | DES-038 | アーカイブ・復元。書き込みは 409 `PROJECT_ARCHIVED` |
| REQ-009 | DES-056、DES-053、DES-061 | DES-038 | メンバー API。メンバー外は 404。`/sync` の `members` |
| REQ-010 | DES-057 | DES-040、DES-050 | `POST /tasks`。担当者はメンバーから選ぶ |
| REQ-011 | DES-057 | DES-040 | `PATCH /tasks/{id}`（プロジェクトの変更を除く。P-6） |
| REQ-012 | DES-057 | DES-040、DES-045 | `DELETE /tasks/{id}`（A のみ。論理削除） |
| REQ-013 | DES-056 | DES-038、DES-050 | 工程 API。親なし。`PROCESS_HAS_TASKS` |
| REQ-014 | DES-051、DES-052、DES-057 | DES-050 | zod 検査。`VALIDATION_FAILED`＋項目の `errors` |
| REQ-015 | DES-057、DES-058 | DES-050 | `hoursVariance`（保存せず計算） |
| REQ-016 | DES-059 | DES-039、DES-048 | `GET /settings`。初期の5段階 |
| REQ-017 | DES-059 | DES-039、DES-050 | 状態 API。`STATUS_IN_USE`・件数の範囲。一括保存 #65（v0.9） |
| REQ-018 | DES-057 | DES-050 | 任意の状態へ直接変更 |
| REQ-019 | DES-057 | DES-050 | 完了扱いへの変更で進捗率100 |
| REQ-020 | DES-059 | DES-038、DES-048 | 区分 API。`CATEGORY_IN_USE`。一括保存 #66（v0.9） |
| REQ-021 | DES-058 | DES-046 | `GET /tasks`（全列） |
| REQ-022 | DES-058 | DES-046 | 絞り込みパラメータ |
| REQ-023 | DES-058 | DES-046 | `sort`。空は末尾 |
| REQ-024 | DES-058 | DES-046 | `mine=true` |
| REQ-025 | DES-058 | DES-040 | `projectId` 省略＝横断 |
| REQ-026 | DES-058 | DES-040 | かんばんの `columns[].count`・上限なし |
| REQ-027 | DES-057 | DES-065 | `POST /tasks/{id}/move` |
| REQ-028 | DES-057 | DES-065 | 同上（隣の状態を指定） |
| REQ-029 | DES-057 | DES-065 | `POST /tasks`（`statusId`、列の末尾） |
| REQ-030 | DES-058 | DES-040 | カードの10項目 |
| REQ-031 | DES-057 | DES-065 | 順序キー。全員共通 |
| REQ-032 | DES-057 | ― | `GET /tasks/{id}` |
| REQ-033 | DES-058 | DES-046 | かんばんの絞り込み・件数 |
| REQ-034 | DES-058（`status.sortOrder`） | DES-039 | 色の割り当ては画面 |
| REQ-035 | DES-058 | DES-040 | `GET /views/gantt` |
| REQ-036 | DES-058 | DES-050 | `today`・`isDone` から画面が判定 |
| REQ-037 | DES-057 | DES-040 | 日程は `PATCH`。409 で巻き戻し |
| REQ-038 | （画面） | ― | 表示単位は画面の状態。API は共通 |
| REQ-039 | DES-058 | DES-040 | 日付が null の項目をそのまま返す |
| REQ-040 | DES-058、DES-061 | DES-050 | `today`（サーバー）・共通関数 |
| REQ-041 | DES-058 | DES-046 | `GET /views/dashboard` |
| REQ-042 | DES-058 | DES-050 | `progressPercent`・`statusCounts` |
| REQ-043 | DES-059 | DES-039 | `PATCH /settings/due-soon-days`（0〜14） |
| REQ-044 | DES-057、DES-060 | DES-041 | 更新と同じトランザクションで履歴 |
| REQ-045 | DES-060 | DES-041 | `GET /tasks/{id}/history` |
| REQ-046 | DES-060 | DES-041、DES-045 | `GET /projects/{id}/history`（A） |
| REQ-047 | DES-062 | DES-040 | `GET /tasks/export`（一覧と同じ条件） |
| REQ-048 | DES-063、DES-066 | DES-043 | 13列・文字コード・記入例の除外 |
| REQ-049 | DES-063、DES-052 | DES-043 | `CSV_VALIDATION_FAILED`・全件か0件 |
| REQ-050 | DES-063 | DES-043 | 担当者名の対応付け・メモへ追記 |
| REQ-051 | DES-062、DES-064、DES-066 | DES-040 | 出力→取り込みの可逆（`E`／`U`） |
| REQ-052 | DES-063 | DES-038、DES-043 | 案件名でプロジェクトを作成・取り込み者をメンバーに |
| REQ-053 | DES-051 | DES-036 | すべての API が DB を正とする |
| REQ-054 | DES-057、DES-052 | DES-044 | 409 `VERSION_CONFLICT`（最終更新者・日時・現在の内容） |
| REQ-055 | DES-057 | DES-044 | `/move`・`PATCH` とも同じ 409 |
| REQ-056 | DES-061 | DES-044、DES-045 | `GET /sync`（20秒ごと） |
| REQ-057 | DES-057、DES-058（`hoursVariance`） | DES-050 | 符号の色は画面 |
| REQ-058 | DES-054、DES-055 | DES-037、DES-050 | 72時間の期限・再設定 |
| REQ-059 | DES-054、DES-053 | DES-037 | TOTP の確認・登録。管理者のみ必須 |
| REQ-060 | DES-055 | DES-037 | `POST /users/{id}/mfa-reset`（自分は不可） |

| NFR | DES（API） | DES（データ） | 実現の要点 |
|-----|-----------|-------------|-----------|
| NFR-001 | DES-058 | DES-046 | サーバー側の絞り込み・並べ替え・集計、圧縮、索引 |
| NFR-002 | DES-057 | DES-044 | 1行の条件付き更新＋履歴を1トランザクション |
| NFR-003 | DES-062、DES-063 | DES-043 | 逐次出力・一括 INSERT |
| NFR-004 | DES-058 | DES-046 | 上限を設けない（かんばん）・前提規模で確認 |
| NFR-005・NFR-007・NFR-011（基盤部分）・NFR-015〜018・NFR-024・NFR-025 | （対象外） | （対象外） | 基盤・画面・文書の設計（基本設計の DES-023・024・026・029・031・032）。NFR-011 は CSV（DES-064）と API 全般のセキュリティ試験で関与 |
| NFR-006 | （対象外） | DES-049、DES-067 | ロール・夜間の論理バックアップ |
| NFR-008 | DES-054 | DES-037、DES-050 | パスワード条件・ロック（第二要素の誤りを含む） |
| NFR-009 | DES-051、DES-054、DES-061 | DES-037 | 無操作60分。`/sync` と、印（`X-Background-Refresh: 1`）のある背景の GET は操作に数えない（v0.14、RV4-001） |
| NFR-010 | DES-053 | DES-049 | 認可の判定順・404／403 の使い分け・状態による制限 |
| NFR-012 | DES-054、DES-055、DES-059、DES-063 | DES-042 | 各 API に `action` を明記 |
| NFR-013 | DES-052 | ― | `requestId`・`INTERNAL_ERROR` は ID のみ。ログは基本設計 DES-022 |
| NFR-014 | DES-059 | DES-039 | 画面操作だけで設定変更。`/sync` の `global` で即時反映 |
| NFR-019 | DES-055 | DES-047 | 個人情報を返さない・名簿の範囲 |
| NFR-020 | DES-055 | DES-047 | `POST /users/{id}/anonymize` |
| NFR-021 | DES-063、DES-064、DES-066 | DES-040、DES-043 | 値の厳密な変換と可逆な無害化 |
| NFR-022 | DES-057、DES-061 | DES-044 | 反映または 409 のどちらか（直列化された書き込み） |
| NFR-023 | DES-059 | DES-039 | お知らせ API・警告 |

**REQ・NFR の漏れ**：なし。ただし次は API では主たる実現がない（画面の仕事）：REQ-034（色）、REQ-038（ガントの表示単位）、REQ-057（文字色）。NFR-006（夜間バックアップの具体）・NFR-005・NFR-024・NFR-025 は基盤の設計に属し、本書・データ編では扱っていない。

## 7. 基本設計への変更提案（API 側）

データ編の3章（P-1〜P-9）に続く提案。**勝手には変えていない。採否は PMO が判断する。**

| # | 提案 | 理由 | 採用しない場合 |
|---|------|------|--------------|
| P-10 | 基本設計 5.6 の E12 に「同じファイルの二重取り込みの警告（ファイルのハッシュ）」を、3.4 の取り込みの流れに「確認画面に警告欄」を加える | 取り込みは新規登録のみのため、同じファイルを2回取り込むとタスクが重複する。警告で防ぐ | 警告なし（運用手順で注意） |
| P-11 | `GET /users/directory` を追加する（5.4 の画面一覧から推定） | 担当者の絞り込みに、メンバーでない人・無効な人も含む名簿が要る。全員の表示名を全員に見せない範囲（共有プロジェクトの人）に絞るため | 全利用者の名簿を全員に返す（U-06 の「見える範囲」と整合しなくなる） |

（データ編の P-3（登録済み管理者の第二要素の確認を先にする）・P-4（`PROJECT_ARCHIVED` は 409）・P-5（CSV 取り込みで担当者をメンバーに追加）・P-6（タスクのプロジェクトは変更不可）が、本書の API 仕様に直接効く。）

**採否（v0.2、設計リーダー。詳細は `設計整合性チェック.md` 4章）**：P-10 **採用**（基本設計 3.4・5.6 に反映）。P-11 **採用**（名簿の範囲は security-auditor の確認待ち）。データ編の P-3・P-4・P-5 は採用、P-6 は発注者確認（暫定で本書のとおり変更不可）。

## 8. 設計上の判断と、確認したい点

**設計上の判断**（要件に明記がなく、本書で置いた決定）

| # | 判断 |
|---|------|
| A-1 | 一覧は `offset` 方式（20,000件の規模で十分）。かんばん・ガント・ダッシュボードはページングしない（かんばんは REQ-026 で件数の上限なし） |
| A-2 | 工数は小数2桁の文字列のみ受け付ける（数値型は不可）。出力も文字列 |
| A-3 | アーカイブ中のプロジェクトのタスクは、`projectId` を指定しない限り一覧・かんばん・ガントに出さない（`includeArchived` で含める）。ダッシュボードは常に除く |
| A-4 | `PATCH` はプロジェクトを変えられない。値が何も変わらない `PATCH` は版番号を上げない |
| A-5 | 工程の削除は2段階（`moveTasksToNone` が未指定なら 409 `PROCESS_HAS_TASKS`） |
| A-6 | 第二要素の誤り・パスワード変更の「現在のパスワード」の誤りも、ログインの失敗回数に数える |
| A-7 | `ACCOUNT_LOCKED` 中は失敗を加算しない（ロックの延長による他人の締め出しを防ぐ。ID を知る攻撃者による15分ごとの締め出し自体は NFR-008 の仕様上残る）。**v0.6：管理者の締め出し（ログインに加え、ログイン済みのセッションの再認証・パスワード変更も止まる）の分析と対策の案は ADR-011（発注者確認 C-27）**。**v0.7：C-27 は ADR-011 の案 A（残るリスクとして受け入れ、警報・WAF の検討・管理者2名以上・推測しにくい ID で備える）で決定**（PMO が発注者の一任により決定、2026-11-15） |
| A-11 | （v0.6、B-17・SEC-053）管理者の失敗回数は第二要素の成功でだけ消す。ロックの判定は同時の要求を含めて5回まで（4.1 の「ロックと失敗の数え方」） |
| A-12 | （v0.6、SEC-052）回数制限・保守モード・`no-store`・操作の記録は照合したルートで判定し、生の URL で判定しない（2.1） |
| A-8 | `POST /auth/mfa/verify` などの第二要素の API は、担当者・閲覧者が呼ぶと 403 `FORBIDDEN` |
| A-9 | CSV 取り込みの `row` はレコード番号（Excel の行番号と一致）。エラーは全件返す |
| A-10 | 並び順だけの変更・振り直しは履歴に残さない（Q-09 暫定）が、変更番号は付くので他画面に反映される |

**確認したい点**

- **発注者へ**：データ編の4章の5点（プロジェクトの変更不可、CSV 取り込みでの担当者の自動メンバー追加、IP の記録、完了扱い1つ以上、匿名化でログイン ID も置き換え）に加えて、**NFR-021 の測定方法**（出力 CSV の文字列の列に `U`〔先頭の `'` の逆変換〕を適用して比較する、という解釈でよいか。5.2.4(5)）。
  - **v0.2 の整理**：発注者への確認は `設計整合性チェック.md` 5章に統合した。プロジェクトの変更不可＝C-04、NFR-021 の測定方法＝C-05、IP の記録＝C-08。自動メンバー追加・完了扱い1つ以上・ログイン ID の置き換えは設計で決定し、承認時に報告する（R-01・R-02・R-04）。
- **ui-ux-designer への事項の回答（v0.2）**：すべて画面編 v0.2 に反映済み（状態ごとの遷移＝画面 4.1・4.2、409・`POSITION_STALE`・`IMPORT_STALE`＝画面 5.4・7.13.4、取り込みの確認画面の `membersToAdd`・警告＝画面 7.13.4、エラー一覧の仮想スクロール＝画面 7.13.3、お知らせの警告＝画面 7.16、`hoursVariance` の「＋」＝画面 5.6、一覧の取得＝画面 7.6、名簿の使い分け＝画面 15.1、入力の上限＝画面 7.11・7.14〜7.16）。
- **ui-ux-designer へ**：
  - 状態ごとの画面の遷移（2.7）。登録済みの管理者は「第二要素→（初期パスワードなら）パスワード変更」の順（P-3）。
  - 409 の `conflict`（最終更新者・日時・現在の内容）の表示、`POSITION_STALE`・`IMPORT_STALE` の表示（最新を読み込む）。
  - 取り込みの確認画面：`ImportSummary` の項目（除外した記入例の行数、未知の列、新規プロジェクト・区分・工程、一致しない担当者名ごとの選択、**メンバーに追加される人の一覧**、警告 `LEADING_APOSTROPHE_REMOVED`・`FORMULA_LIKE_VALUES`・`DUPLICATE_FILE`）。
  - エラー一覧は全件（5,000行の場合は多数）。ページ送りか仮想スクロールが要る。
  - お知らせの登録時の警告（`MAINTENANCE_SHORT_NOTICE`・`MAINTENANCE_OUTSIDE_WINDOW`）の表示。
  - かんばんのカードの `hoursVariance`（文字列。「＋」は画面で付ける）。`today` を使った期限の強調。
  - タスク一覧は `limit=1000` で最初の取得、続きは `offset`。`no` は結果の連番。
  - `GET /users/directory`（絞り込み用）と `GET /projects/{id}/members`（担当者の選択肢用）の使い分け。
  - 入力欄の上限：状態30・区分50・工程100・プロジェクト100・説明2,000・お知らせ1,000・表示名50・タスク名100・メモ2,000。
- **security-auditor へ**：5.2.5 の6論点に加えて、①CSRF（`X-CSRF-Token`＋Origin の検査。ログインだけ Origin のみ）、②ログインの時間差の対策（ダミーのハッシュ計算）、③`INITIAL_PASSWORD_EXPIRED` が「パスワードが正しいときだけ」返るために、ID の存在を推測できないか（正しいパスワードを知る者だけが得る情報なので許容と判断）、④`LOGIN_FAILED` が無効な利用者にも同じ応答、⑤接続元ごとの回数制限が台数ごとのメモリ（複数台で緩む）、⑥初期パスワードを知る攻撃者が、未登録の管理者のアカウントで第二要素を自分の端末に登録できる余地（P-3 は登録済みの管理者を守るが、**未登録の管理者の初期パスワードの72時間の漏えいは残る**。伝え方は運用手順書）、⑦`GET /users/directory` の範囲。
- **発注者へ（v0.6、SEC-056。`設計整合性チェック.md` C-26・12.3）**：管理者の無効化（#13）・再有効化（#14）を、対象が管理者のときに重要な管理操作（再認証〔#64〕と `security.admin_event`〔`admin_deactivated`・`admin_reactivated`〕）に加えるか。設計担当の推奨は **加える**（案 B）。決まるまでは現行（対象外）のまま。→ **v0.7：案 B で決定**（PMO が発注者の一任により決定、2026-11-15）。#13・#14・4.2 に反映した。

## 9. 実装担当への指示事項

1. 入力検査・エラーコード・業務規則は `src/shared` の zod／定数・関数に置き、`openapi.yaml` はそこから生成する。CI で本書の3章の一覧との差分を検査する（エンドポイントの数・パス・メソッド）。
2. 権限の表（2.8）は `permissions.ts` の1つの表。全セル×3権限の自動試験（REQ-005・NFR-010）を必須にする。
3. 4つのタスク取得 API（一覧・かんばん・ガント・CSV）は `buildTaskQuery` を共用する。一覧と CSV の ID の並びの一致を結合試験にする（REQ-047）。
4. 版管理する表への書き込みは `withWriteTransaction()` を通す（データ編 6章）。`PATCH`・`/move`・`DELETE`・CSV 確定のすべてで、版の比較・履歴・監査ログを同じトランザクションで行う。
5. NFR-022 の試験（1,000回の同時更新）は、全更新が「反映」か「409」のどちらかであること、および `GET /sync` が変更の取りこぼしをしないこと（書き込みと並行してポーリングし、最終的な状態と一致）を確認する。
6. CSV：`E`・`U` の関数・列の定義表（文字列／型付き）・文字コードの判定・日付シリアル値の変換は `src/shared` か `src/api/modules/csv` に置き、単体試験と性質試験（~~`fast-check`~~ v0.17：固定の種の疑似乱数。B-114）を必須にする（5.2.4(8)、5.5）。**CSV・表計算の形式の出力を新しく作るときは、必ずこの共通の出力関数を通す**（制作で対応：SEC-022）。
7. 制作で対応する指摘（v0.3）：SEC-019（ログで伏せる項目を共有パッケージの定数で列挙：`password`・`initialPassword`・`newPassword`・`currentPassword`・`secret`・`otpauthUri`・`code`・`enrollmentCode`・`csrfToken`・Cookie。要求本文は記録しない。全 API の要求例を通す単体試験）、SEC-017（QR は画面内で生成し、CSP の `connect-src 'self'`・`img-src 'self' data:`）、SEC-003〜006・014・015・021 は該当の節の注記のとおり。
8. **v0.9（インクリメント2のレビューへの PMO の決定。backend-developer）**：
   - #65・#66（4.7「一括保存」）。権限表に2行を足し、全セルの試験を広げる。試験：名前の入れ替え（A↔B）が1回で通ること、`baseCursor` の後に他の管理者が追加・変更した行を送らなかったら 409 で何も変わらないこと（v0.10）、途中の検査で失敗したら何も変わらないこと（全件の版・名前・並び・監査の行数が要求の前と同じ）、使用中・個数・完了扱い・版の不一致・削除済みの行、変更なしの 200（監査も0件）。**v0.11（RV2-017）**：監査は1要求で1件の `settings.status.replace`／`settings.category.replace` で、`detail` の `created`・`deleted`・`updated`（前後の値）・`order` が実際の変更と一致すること。使用中の 409 は、複数の使用中の行で合計の件数と `inUse[]` の各行が正しいこと。状態の行の `isDone` の省略は 400 `REQUIRED`（`items[i].isDone`）で、共有のスキーマから `.optional().default(false)` を外す。**番号は #65（状態）・#66（区分）で確定**（v0.10、PMO）。
   - #56 の `endNow`（4.7）。試験：予約の行（開始がちょうど現在を含む）・表示中の行・終了済みの行（変更なしの 200）・日付の項目との同時の指定（400）・版の不一致。
   - 監査：`notice.create`・`notice.update` の `detail.body`、#22 の `project.update`（4.3 補足。説明は長さと SHA-256 だけ）。
   - 受け付けない文字（データ編 2.12(1)）を共有のスキーマで定義し、API・画面・CSV の `TEXT_INVALID_CHAR` で同じ定数を使う。
   - #1〜#7・#9〜#18・#64 の権限表への移行はインクリメント3（2.8）。
9. **v0.12（インクリメント3のレビューへの PMO の決定。2026-11-16）**：
   - backend-developer：担当者の絞り込みの繰り返し・`none`（4.5。共有の `listTasksQuerySchema`・`kanbanQuerySchema`・`buildTaskQuery`。試験：複数の ID・`none` だけ・`none` と ID の組み合わせ・51件・不正な値）、`project.isArchived`（2.2。#33〜#37 の応答）、「すでにその位置」を見える範囲で判定（#37、SEC-081。試験：見えないカードが A と X の間にあっても `{after: A, before: B}` は版を進めない）、担当者の検査の順序（4.4、SEC-084。試験を直す）、受け付けない文字の追加（データ編 2.12(1)、SEC-085。共有の定数。試験：U+034F・U+17B4・U+17B5・U+2800 は拒否、異体字セレクタ U+FE00〜FE0F・U+E0100〜E01EF〔IVS の例・絵文字の異体字〕は保存できる）、`policyFor` の上書きの廃止と凍結（2.8、SEC-086）、`fractional-indexing` を `4.0.0` に固定（データ編 2.9、RV3-010）、移動の削除済みの 409 の試験（#37、RV3-011①）。
   - frontend-developer：かんばんのドラッグは dnd-kit（ADR-008。RV3-001）。担当者の絞り込みの複数選択と「（未設定）」（画面編 7.6.4・5.9）。`project.isArchived` を使い、アーカイブ中かを知るための #19 の取得をやめてよい（2.2）。
   - tech-writer：第三者のライセンス一覧に `fractional-indexing` 4.0.0（**CC0-1.0**）、`@dnd-kit/core`・`@dnd-kit/sortable`・`@dnd-kit/utilities`、`@tanstack/react-virtual` を載せる（基本設計 9章）。
10. **v0.14（インクリメント4のレビューへの PMO の決定。2026-11-16）**：
   - backend-developer：①ガードで、GET かつ `X-Background-Refresh: 1` のときは `activity: 'none'`（2.1。RV4-001）。試験：印のある GET で `last_activity_at` が変わらない、印のない GET で変わる、印のある書き込みは数える、値が `1` 以外は印なしと同じ。②マイグレーション 0007（`tasks.seq`。データ編 2.2.11・2.5）と、登録順の並びの鍵を `created_at, id` から `seq` へ（#33・#42・#43・#58、`buildTaskQuery`。2.3。かんばん #41 のカードの `(sort_key, id)` は変えない）。試験：1つのトランザクションでまとめて登録した行が登録の順に並ぶこと、CSV 取り込み（#62）でファイルの行の順に `seq` が付くこと。**インクリメント5（CSV 取り込み）の前に入れる**。③#42 の `projectIsArchived`（4.5。RV4-007）と `seq`（v0.15。**v0.16 で `order` に置き換え**、SEC-095）。
   - frontend-developer：①背景の取り直し（変更確認の取り直し・焦点の戻り・再接続・お知らせの定期の取り直し）に `X-Background-Refresh: 1` を付け、それらの応答で「最後の操作の時刻」を進めない（画面編 5.8）。②`since` は `/sync` の応答の `cursor` だけで進め、自分の書き込みは `{ taskId → version }` の記録で強調から除く（4.8・画面編 5.3。RV4-002・003）。③#42 の `projectIsArchived` でアーカイブ中の棒を読み取り専用にする（画面編 7.8.5）。
   - devops-engineer（インクリメント7）：本番の `BUILD_ID` を必須にし、デプロイの設定に含める（2.4、ADR-006）。CSP の `style-src`・`font-src`・`connect-src` は `'self'`（画面編 16章-7。SEC-092 ②）。
11. **v0.16（インクリメント5のレビューへの PMO の決定。2026-11-17）**：
   - backend-developer：①#40 の `actorId`・`entity.isDeleted`・`importTaskCount`（4.6。試験：操作者の絞り込み、後から削除したタスクの前の行が `isDeleted: true`、2つのプロジェクトにまたがる取り込みの件数がプロジェクトごと、`actorId` が UUID でなければ 400）。②#62 の同時1本を `CSV_COMMIT_LOCK_KEY` の `pg_try_advisory_xact_lock` で（4.10。試験：2つの接続で同時に確定すると2本目が 409 `IMPORT_IN_PROGRESS`、1本目の終了後は取れる）。③#58 の利用者ごとの同時1本（429）と `Buffer.concat`。④#59 の列の数の上限・見出しの照合表・途中の時間の判定（`CSV_TOO_MANY_COLUMNS`・`CSV_TIMEOUT`。5.3・5.4。SEC-097 ⑥の試験）、エラーの並べてからの切り詰め（RV5-008）。⑤監査 `csv.import.commit` の `detail` から名前を外す（4.10 #62。SEC-101 ③）。⑥5.5 #3 の移行の DB 試験を 5.2.4(5) の比べ方で（RV5-003）。⑦インクリメント7：期限切れの取り込みを状態によらず削除する定期処理（データ編 2.11。SEC-101 ①）と `ops_replace_name_in_memos()`（データ編 2.11。B-101）。
   - frontend-developer：画面編 v0.14 の 7.6.6・7.12・7.13（ファイル名、#40 の拡張の利用、エラーの総数、自動保存、結果の確認の間隔と打ち切り、見出しの role、`message` の行番号の除き方、削除後の 404 の文言）。#42 の `order`（7.8.3）。
12. **v0.18（インクリメント6・7 のレビューへの決定。2026-11-19。`設計整合性チェック.md` 20章）**：
   - backend-developer：①#6 の照合を HMAC 方式・SHA-256 方式の両方に（試験：両方式の正しいコード、32バイト・33バイトの誤り、印の違う33バイト、長さの違う値はすべて不一致）。運用 CLI の `reset-mfa`・`bootstrap-admin` は128ビット以上のコードと SHA-256 方式の値を作り、`ENROLL_CODE_HMAC_KEY` を受け取らない（RV7-007 の (a) は解消）。②画面の配信（2.1「画面の配信」）。③CSP を共有の `CONTENT_SECURITY_POLICY` に移し `default-src 'none'`・`base-uri 'none'` に、本番の報告だけモードの warn と `securityEvent`（2.1「セキュリティヘッダー」）。④監査ログの写しの項目を許可した一覧に限る（データ編 2.4。ADR-007）。⑤マイグレーション 0009（データ編 2.5）。⑥`EXPORT_LIMITS` の値は暫定のまま（4.9）。
   - frontend-developer：`__BUILD_ID__` と `index.html` の meta（2.4。ADR-006 追記案）、#58 の 429 の1つの文（画面編 7.6.6）、`check-csp.mjs` は `CONTENT_SECURITY_POLICY` を読む。
   - devops-engineer：Step Functions（ADR-010 追記案 F）、ダイジェスト・buildId の分割（ADR-006 追記案）、Dockerfile・entrypoint、smoke の2つの比較、`csv_export_threshold`・CSP の報告だけモードのアラーム、管理者の事象のメールの文の注記（ADR-007）。
