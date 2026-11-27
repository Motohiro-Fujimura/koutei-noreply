# プロジェクト進捗台帳

| 項目 | 内容 |
|------|------|
| プロジェクト名 | Web版工程管理システム |
| 開始日 | 2026-11-13 |
| 現在フェーズ | 7. テスト（4. 制作は完了） |
| 最終更新 | 2026-11-25 |

## フェーズ状況

| # | フェーズ | 担当エージェント | 状態 | 成果物 | 承認 | 差し戻し回数 | 備考 |
|---|---------|----------------|------|--------|------|-------------|------|
| 1 | 企画 | product-planner | 完了 | docs/01_planning/企画書.md（v0.1） | 承認済（2026-11-14） | 0 | 確認事項は要件定義で扱う。参考：既存のかんばんボード型タスク管理 |
| 2 | 要件定義 | requirements-analyst | 完了 | docs/02_requirements/要件定義書.md（v0.5） | 承認済（2026-11-14） | 0 | 全60件 Must。規模見込み約105〜180人日（企画書の約1.8倍）。社外公開対策は反映済み |
| 3 | 設計 | system-architect → data-api-designer / ui-ux-designer | 完了 | docs/03_design/基本設計書.md・詳細設計_データ/API/画面.md（v0.3）、設計整合性チェック.md（v0.2）、ADR-001〜010 | | 0 | REQ・NFR 網羅率100%。設計セキュリティ「条件付き承認可」。発注者確認 C-01〜C-24 |
| 4 | 制作 | backend-developer / frontend-developer | 完了 | docs/04_build/実装メモ.md（作業計画）、apps/・packages/ ほか | | 0 | インクリメント0〜7 すべて完了（最新 2341da1） |
| 5 | レビュー | code-reviewer / security-auditor | 未着手 | | | 0 | |
| 6 | デバッグ | debugger | 未着手 | | | 0 | |
| 7 | テスト | test-engineer / qa-engineer | 進行中 | docs/07_test/テスト計画書.md（v0.3）ほか、BUG-001〜006 | | 0 | 7a：工程A〜F 完了（a4b62f4）。残りは工程G（非機能）・H（中間報告）。7b は stg の後 |
| 8 | 検収 | acceptance-inspector | 未着手 | | | 0 | |
| 9 | デプロイ | devops-engineer → release-manager | 未着手 | | | 0 | |
| 10 | 運用 | sre-operator | 未着手 | | | 0 | |
| 11 | 保守 | maintenance-engineer | 未着手 | | | 0 | |
| 横断 | 文書化 | tech-writer | 未着手 | | | 0 | README・マニュアル類 |

状態：未着手 / 進行中 / 差し戻し / 承認待ち / 完了

差し戻し回数：同じ理由の差し戻しが連続した回数を記録する。3回に達したら作業を止め、人に状況を報告して判断を仰ぐ（CLAUDE.md 3章）。

## ゲート・承認状況

◎ は人間の明示的な承認が必要なフェーズ。承認なしに次フェーズへ進まない。

| # | フェーズ | ゲート条件 | 承認者 | 承認日 | 承認状態 |
|---|---------|-----------|--------|--------|----------|
| 1 | 企画 | ◎ 企画承認 | 発注者 | 2026-11-14 | 承認済 |
| 2 | 要件定義 | ◎ 要件承認 | 発注者 | 2026-11-14 | 承認済（U-08 は未定のまま） |
| 3 | 設計 | ◎ 設計承認 | 発注者 | 2026-11-14 | 承認済（AWS 版。C-22 は推奨どおり採用） |
| 4 | 制作 | ― | ― | ― | ― |
| 5 | レビュー | 重大指摘0件 | ― | ― | 未達 |
| 6 | デバッグ | 再現・修正・再テスト済 | ― | ― | 未達 |
| 7 | テスト | 合格基準達成 | ― | ― | 未達 |
| 8 | 検収 | ◎ 検収承認 | （未設定） | YYYY-MM-DD | 未承認 |
| 9 | デプロイ | ◎ 本番リリース承認 | （未設定） | YYYY-MM-DD | 未承認 |
| 10 | 運用 | ― | ― | ― | ― |
| 11 | 保守 | 変更規模により人判断 | （未設定） | YYYY-MM-DD | 未判断 |
| 横断 | 文書化 | ― | ― | ― | ― |

## ID追跡

件数は各フェーズ完了時に更新する。

| 種別 | ID形式 | 総数 | 未解決数 | 備考 |
|------|--------|------|----------|------|
| 要件 | REQ-001 | 60 | 60 | 未解決＝設計・テストに未対応（全件 Must） |
| 非機能要件 | NFR-001 | 25 | 25 | 未解決＝設計・テストに未対応（Must 18 / Should 7） |
| 設計 | DES-001 | 35 | 35 | 未解決＝実装未対応（基本設計分。詳細設計で追加予定） |
| テストケース | TC-001 | 0 | 0 | 未解決＝未実施または不合格 |
| 不具合 | BUG-001 | 0 | 0 | 未解決＝修正・再テスト未完了 |
| 変更要求 | CR-001 | 0 | 0 | 未解決＝未対応・保留 |
| 判断記録 | ADR-001 | 10 | 0 | 2026-11-14 すべて承認。ADR-008（ガント部品）は制作初期の試作で結果を追記 |

### ID一覧

| ID | 種別 | 件名 | 関連ID | 状態 | 更新日 |
|----|------|------|--------|------|--------|
| | | | | | |

## 判断待ち事項

- 発注者確認（docs/03_design/設計整合性チェック.md）の未回答分：C-04〜C-11、C-21、C-23、C-24、C-12〜C-20（制作・運用の準備で順次確認）
- 制作の最初：ガント部品の試作（2人日）。権限まわりの CDK の前に SEC-035（復元は2名承認の ProdRestore に分離など）と SEC-037 の記述修正を ADR-010 へ追記。本番デプロイ前に GitHub の production・production-infra 保護と CODEOWNERS を設定
- 最初の bootstrap 前：SEC-028 の反映、C-23・C-24 の回答、ProdAudit・ProdOps・BreakGlass の承認者と作業者の指名
- 制作中に判断：SEC-033 の VPC エンドポイント（月約+1.5万円）
- 要件定義書9章のその他の未決事項（U-02、U-06〜U-16、U-18、U-19、U-23）
- 7b（stg）で判断：1つの出口 IP から20名分を測り、接続元 IP ごとの回数制限（1分600回・認証20回）を見直すか決める（2026-11-24 発注者決定）
- テスト工程：RV7-025（ログイン前のリンク）、Enter の「確定しました」が保存の通知で上書きされる動き（system-architect）、予備診断の実施時期、OpenAPI 定義の作成

## 履歴

| 日付 | 出来事 | 担当 |
|------|--------|------|
| 2026-11-13 | プロジェクト開始。フェーズ1（企画）に着手 | PMO |
| 2026-11-13 | 企画書 v0.1 作成。企画承認待ち | product-planner |
| 2026-11-14 | 企画承認（企画書 v0.1）。既存のかんばんボード型タスク管理を参考資料として追加するよう指示あり | 発注者 |
| 2026-11-14 | フェーズ2（要件定義）に着手 | PMO |
| 2026-11-14 | 要件定義書 v0.1 作成。Excel・Word 資料を PMO が抽出し、v0.2 で確定情報に更新。要件承認待ち | requirements-analyst |
| 2026-11-14 | v0.2 への回答：Should・Could も MVP に含める／稼働は全日 6〜22時／利用者20人／クラウド前提／ID・初期パスワードは管理者が設定、利用者はパスワード変更可、社外・スマートフォンからの利用あり。v0.3 に改訂中 | 発注者 |
| 2026-11-14 | 要件定義書 v0.3 作成（全57件 Must、NFR 25件、社外公開対策を未決事項 U-20〜U-23 に追加）。要件承認待ち | requirements-analyst |
| 2026-11-14 | U-20〜U-22 を推奨どおりと回答。要件定義書 v0.4（REQ-058〜060 追加、全60件 Must） | 発注者／requirements-analyst |
| 2026-11-14 | NFR-005（稼働率 99.5%）を Must にすると回答。要件定義書 v0.5 | 発注者／PMO |
| 2026-11-14 | 要件承認（要件定義書 v0.5）。予算・時期（U-08）は未定のまま、設計フェーズの再見積もり後に相談 | 発注者 |
| 2026-11-14 | フェーズ3（設計）に着手。基本設計を system-architect に依頼 | PMO |
| 2026-11-14 | 基本設計書と ADR-001〜009（提案）作成。Azure＋TypeScript 構成、99.5% は冗長化なしで満たせる見込み、規模約115〜185人日、月額約2.5〜4.8万円。詳細設計（データ・API／画面）を並列で依頼 | system-architect |
| 2026-11-14 | 詳細設計（データ・API／画面）完成。整合性チェックと変更提案の採否を system-architect に、設計のセキュリティ確認を security-auditor に並列で依頼 | data-api-designer／ui-ux-designer |
| 2026-11-14 | 設計セキュリティ確認：SEC-001〜022（High 1、Medium 9、Low 12）、判定リリース不可。整合性チェック：REQ・NFR 網羅率100%、食い違い24件解消、規模約125〜200人日。承認前に SEC-001・002・007〜010 を設計へ反映するよう system-architect に依頼 | security-auditor／system-architect |
| 2026-11-14 | SEC-001・002・007〜010 を設計に反映（設計文書 v0.3、ADR-010 追加、API 64本）。規模約135〜215人日、月額約2.5〜5.0万円。security-auditor に再レビューを依頼 | system-architect |
| 2026-11-14 | 再レビュー：6件すべて解消、新規指摘 SEC-023〜027（Medium 1、Low 4）。設計段階の判定「条件付き承認可」。設計承認待ち | security-auditor |
| 2026-11-14 | 発注者回答：C-01 クラウドは Azure ではなく AWS にする／C-02 障害対応体制と C-03 規模・費用は推奨どおり／「これで進める」。AWS 版への設計改訂を system-architect に依頼 | 発注者 |
| 2026-11-14 | AWS 版に改訂（基本設計書・詳細設計 v0.4、整合性チェック v0.3、ADR-001・004・006・007・010 全面改訂）。99.5% のため Fargate 2タスク＋RDS Multi-AZ、IaC は AWS CDK。規模約140〜225人日、月額約5.1〜7.6万円（Azure 案より約+2.6万円）→ 発注者に C-25 で再確認。インフラ部分のセキュリティ再確認を security-auditor に依頼 | system-architect |
| 2026-11-14 | AWS 版の再確認：承認前に直すべきもの（Critical・High）なし、判定「条件付き承認可」維持。新規 SEC-028〜034（Medium 4、Low 3）。条件：C-22・C-25 の回答、制作開始前に SEC-029〜031 を ADR-010 へ追記、最初の bootstrap 前に SEC-028 を反映 | security-auditor |
| 2026-11-14 | 設計承認（AWS 版）。C-25（規模約140〜225人日、月額約5.1〜7.6万円）了承、C-22（再認証）は推奨どおり採用。CLAUDE.md 5章に技術スタックを追記。SEC-029〜031 の ADR-010 追記と ADR の承認状態への更新を system-architect に依頼 | 発注者／PMO |
| 2026-11-14 | ADR-001〜010 を承認に更新、SEC-029〜031 を ADR-010 に追記（ProdOps・ProdView・ProdAudit、migrate は CDK のみ登録）。整合性チェック v0.4、基本設計書 1.0（承認済）。追記箇所の再確認を security-auditor に依頼 | system-architect |
| 2026-11-14 | CDK 着手前の再確認：SEC-029〜031 解消。新規 SEC-035（Medium：復元権限が ProdOps に常時付く）、SEC-036〜038（Low）。CDK は条件付きで着手可（権限まわりの CDK は SEC-035 を ADR-010 に追記してから） | security-auditor |
| 2026-11-14 | フェーズ4（制作）に着手。作業計画（インクリメント0〜7）を実装メモに記載。この PC に Node.js・PostgreSQL がなく、導入の了承待ち | PMO |
| 2026-11-15 | 開発環境を導入（Node.js 24.22.1、pnpm 10.34.9、PostgreSQL 17.12）。作業フォルダを git init。インクリメント0（土台）を backend／frontend に並列で依頼 | 発注者／PMO |
| 2026-11-15 | インクリメント0 実装完了：lint・型・整形・単体テスト 248件合格、DB 試験 36件合格（koutei_test）。開発 DB koutei_dev の作り直し（prisma migrate reset）は人の操作待ち。コードレビューとセキュリティ監査を並列で依頼 | backend／frontend／PMO |
| 2026-11-15 | インクリメント0 レビュー：コード Critical 0・Major 5・Minor 16・Nit 6（RV0-001〜027）、セキュリティ Critical/High/Medium 0・Low 11（SEC-039〜049）。Major のため差し戻し（1回目）：backend に RV0-001〜004 と関連 SEC、frontend に RV0-005 ほか、system-architect に設計書の記述修正と判断事項を並列で依頼。開発 DB の作り直しは修正後に1回だけ行う | code-reviewer／security-auditor／PMO |
| 2026-11-15 | 差し戻し1回目の修正完了。設計文書 v0.5（データ・API・画面、整合性チェック、ADR-006 追記）。PMO 確認：単体テスト 293件・DB 試験 47件合格。再レビューを並列で依頼 | backend／frontend／system-architect／PMO |
| 2026-11-15 | 再レビュー：コード合格（Major 5件すべて解消、新規 Minor 2・Nit 1）、セキュリティ条件付き合格（Critical/High 0、新規 Low 2：SEC-050・051）。インクリメント0 完了。最初のコミット前に gitleaks・SEC-051・.env.example の目視確認が必要 | code-reviewer／security-auditor／PMO |
| 2026-11-15 | 開発 DB koutei_dev を最終版のマイグレーションで作り直し（発注者が実行）。インクリメント1（認証・ユーザー管理）を backend／frontend に、インクリメント0'（ガント部品の試作）を frontend にもう1名、並列で依頼 | 発注者／PMO |
| 2026-11-15 | インクリメント0' 試作完了（spikes/gantt、ADR-008 に結果を追記、状態欄は未変更）。推奨は案 A（SVAR React Gantt 2.8.2）を条件付きで継続。300件の表示 p95 1.83秒（CPU 1/4 抑制時 2.18秒）で余裕が小さく、インクリメント4の最初に stg 相当で再測定する条件。詳細設計 7.8 の4点（スマホ表示、月単位の幅、開始＞終了の扱い、性能の条件）が発注者の判断待ち | frontend／PMO |
| 2026-11-15 | インクリメント1 実装完了（API 18本、マイグレーション 0006、画面 SCR-01〜04・14、再認証、期限予告）。PMO 確認：整形・lint・型合格、単体テスト 547件（shared 118・api 251・web 178）・DB 試験 184件合格。開発用の認証鍵の追加と dev-admin の作り直しは発注者の操作待ち。コードレビューとセキュリティ監査を並列で依頼 | backend／frontend／PMO |
| 2026-11-15 | インクリメント1 レビュー：コード条件付き合格（Major 2：RV1-001 期限で画面がログアウトしない、RV1-002 QR 符号化の MIT ライセンス表示なし。Minor 10・Nit 5）、セキュリティ差し戻し（High 1：SEC-053 ロックの競合、Medium 2：SEC-052・054、Low 4、Info 6）。インクリメント0の持ち越し RV0-016・019・026・028・029、SEC-049・050 は解消。差し戻し（1回目）：backend・frontend・system-architect に並列で依頼。発注者の判断待ち：RV1-002 の扱い、Q-06、10万件の一覧、SEC-056 | code-reviewer／security-auditor／PMO |
| 2026-11-15 | 判断：RV1-002 は案1（MIT の著作権表示とライセンス文を付けて QR 符号化を使い続ける）を発注者が決定。ほかは発注者が PMO に一任し、PMO が決定：ADR-008 は案 A を条件付きで承認（詳細設計 7.8 のスマホ・月幅 102px・開始＞終了の自動補正を設計に取り込み、インクリメント4の最初に stg 相当で再測定）、SEC-056／C-26 は案 B（管理者を対象とする無効化・再有効化に再認証と通知）、C-27 は案 A（受け入れ＋警報・WAF・管理者2名以上・推測しにくい ID）、Q-06 は外部照会を許可（本番は明示設定と https のみ）、よく使われるパスワードは商用可の10万件の一覧（SecLists 案、stg 前に取り込み）、B-17 の副作用は受け入れ。設計への反映を system-architect に依頼 | 発注者／PMO |
| 2026-11-15 | インクリメント1 差し戻し1回目の修正完了（backend：SEC-052・053 ほか、同時20件の誤りで照合5件を全6経路で確認。frontend：RV1-001〜005 ほか、QR に MIT 表示と往復試験。設計 v0.7、ADR-008・011 承認済み）。PMO 確認：整形・lint・型合格、単体テスト 602件・DB 試験 213件合格。再レビューを並列で依頼。持ち越し予定：お知らせの帯・入力破棄の確認はインクリメント2、競合ダイアログは3、DES-127 は4 | backend／frontend／system-architect／PMO |
| 2026-11-15 | インクリメント1 再レビュー：コード合格（Critical/Major 0、新規 Nit 2：RV1-018・019）、セキュリティ条件付き合格（Critical/High 0、新規 Low 1：SEC-065、Info 2：SEC-066・067）。**インクリメント1 完了**。持ち越し：RV1-018・019、SEC-065〜067（インクリメント2で対応）。検収まで：QR の実機読み取り（qa-engineer）。stg の前：10万件の一覧の取り込みと件数の試験。リリース時：第三者ライセンス一覧に THIRD_PARTY_NOTICES.md | code-reviewer／security-auditor／PMO |
| 2026-11-15 | 最初のコミット（38e5998、main、303ファイル。秘密のパターン検索で問題なし、gitleaks は push 前に実施）と .gitattributes（87ccfcd、行末 LF）。インクリメント2（プロジェクト・工程・設定・お知らせ）を backend／frontend に並列で依頼。持ち越し SEC-065・066・067、RV1-018・019、お知らせの帯、入力破棄の確認を含む | 発注者／PMO |
| 2026-11-15 | インクリメント2 実装完了（API 28本、権限表と169ケースの試験、画面 SCR-10・11・15・16、お知らせの帯、入力破棄の確認）。PMO 確認：整形・lint・型合格、単体テスト 761件（shared 145・api 282・web 334）・DB 試験 470件合格。PMO 決定（一任による）：お知らせの削除は「表示を終了」で代える、工程一覧に taskCount を追加、B-39 は 400 USER_INACTIVE に統一。コードレビュー・セキュリティ監査・設計の反映を並列で依頼 | backend／frontend／PMO |
| 2026-11-15 | インクリメント2 レビュー：コード条件付き合格（Major 2：RV2-001 競合の［閉じる］後に他人の変更を上書き、RV2-002 SCR-15 の保存が一括でない。Minor 7・Nit 5）、セキュリティ合格（Critical/High/Medium 0、Low 4・Info 5）。設計 v0.8。PMO 決定（一任による）：RV2-001 は変えた項目だけ送り未変更は最新に置換、RV2-002 は一括保存の API（PUT /settings/statuses・categories）を追加、SEC-071 はサーバー時刻で表示を終了（endNow）・予約の取り消しを追加（C-28 案B）・監査に本文を記録、SEC-069 は双方向・ゼロ幅の文字を拒否し表示を isolate、SEC-074 はプロジェクト編集を監査に記録、#1〜#18・#64 の権限表への移行はインクリメント3。差し戻し（1回目）：backend・frontend・system-architect に並列で依頼 | code-reviewer／security-auditor／PMO |
| 2026-11-15 | インクリメント2 差し戻し1回目の修正完了（一括保存 #65・#66 と baseCursor、変えた項目だけ送る保存と「他の人も変更」の表示、endNow、見えない文字の拒否と bdi、プロジェクト編集の監査、全ルートの権限宣言の検査）。設計 v0.10（PMO 決定：baseCursor、tasks.memo も同じ文字の制限、endNow の扱い、両者が変えた項目の表示、結合絵文字の制限は受け入れ）。PMO 確認：整形・lint・型合格、単体テスト 829件（shared 177・api 293・web 359）・DB 試験 569件合格（7件は意図した skip）。再レビューを並列で依頼 | backend／frontend／system-architect／PMO |
| 2026-11-15 | インクリメント2 再レビュー：コード合格（Critical/Major 0、新規 Minor 3：RV2-015〜017）、セキュリティ合格（Critical/High/Medium/Low 0、新規 Info 4：SEC-077〜080）。**インクリメント2 完了**。持ち越し：RV2-015〜017、SEC-077〜080（インクリメント3）、SEC-075（CSV 出力）。インクリメント3の最初に #1〜#18・#64 を権限表へ。未コミット | code-reviewer／security-auditor／PMO |
| 2026-11-15 | インクリメント2 をコミット（bcd40c3、main）。インクリメント3（タスク・一覧・かんばん・タスク詳細と競合ダイアログ）を backend／frontend に並列で依頼。権限表への移行と持ち越し RV2-015〜017・SEC-077〜080 を含む。PMO 決定（一任による）：RV2-017 は一括保存の監査を1件の `.replace` にまとめる実装を設計に採用し、`isDone` は必須にする。設計の更新を system-architect に依頼 | 発注者／PMO |
| 2026-11-15 | 設計 v0.11（RV2-017 を反映。一括保存の監査は `.replace` の1件、使用中の件数は合計＋`inUse[]`、`isDone` は必須）。PMO 決定（一任による。設計整合性チェック 16.3 の6点）：①SCR-09 の変更履歴タブはインクリメント3では隠す（#39 はインクリメント4）、②タスクの書き込みの変更履歴はインクリメント3で記録する、③SCR-06 の CSV 出力ボタンはインクリメント5まで隠す、④`/sync` はインクリメント4のまま。インクリメント3は自分の書き込み後の取り直しと手動の更新、競合は 409 で検知、⑤⑥DES-058 は 3（#33・#41）と 4（#42・#43）に分かれ、SCR-09 の競合ダイアログ（DES-125）にも「［閉じる］の後」の規則を適用する。運用の警報・検索は `.replace` を含めること（devops・sre へ）。実装メモ §1 の設計の版（v0.4・64本）は古いので、次の更新で直す | system-architect／PMO |
| 2026-11-16 | インクリメント3 実装完了（タスクの API 7本、#1〜#18・#64 を権限表へ移行、SCR-06・07・09、持ち越し RV2-015〜017・SEC-077〜080）。新しい依存 fractional-indexing 4.0.0（CC0-1.0。設計は MIT と記載）。PMO 確認：整形・lint・型・ビルド合格、単体テスト 976件（shared 218・api 315・web 443）・DB 試験 816件合格（67件は意図した skip）。コードレビューとセキュリティ監査を並列で依頼 | backend／frontend／PMO |
| 2026-11-16 | インクリメント3 レビュー：コード条件付き合格（Major 2：RV3-001 かんばんが ADR-008 の dnd-kit でなく自作、RV3-002 URL の絞り込みを検査せず画面全体がエラーになる。Minor 12・Nit 5）、セキュリティ合格（Critical〜Low 0、Info 7：SEC-081〜087）。PMO 決定（一任による）：dnd-kit を採用（ADR-008 のとおり）、TanStack Virtual を追加（設計 5.10 のとおり）、担当者の絞り込みを複数・未設定に広げる（今回）、タスクの応答に project.isArchived を追加、fractional-indexing は CC0-1.0 のまま 4.0.0 に固定して採用、SEC-081（見えないカードの1ビット）は直す。差し戻し（1回目）：backend（依存の追加を最初に）・frontend・system-architect に並列で依頼 | code-reviewer／security-auditor／PMO |
| 2026-11-16 | システムの停止から再開。インクリメント3 差し戻し1回目の修正完了（かんばんを dnd-kit で作り直し、URL の絞り込みの検査、担当者の複数・未設定、仮想スクロール、isArchived、SEC-081・084〜086）。設計 v0.13（17.4 の未決7点を PMO が決定）。発注者が開発用の鍵の追加と dev-admin の作り直しを完了。開発用サーバー（API 3000・画面 5173）をブラウザのペインで起動（Vite のプロキシ先を 127.0.0.1 に修正）。PMO 確認：整形・lint・型・ビルド合格、単体テスト 1,005件（shared 224・api 314・web 467）・DB 試験 822件合格（67件は意図した skip）。再レビューを並列で依頼。実ブラウザでのドラッグ・仮想スクロールの確認が残る | backend／frontend／system-architect／発注者／PMO |
| 2026-11-16 | インクリメント3 再レビュー：セキュリティ合格（Critical〜Low 0、新規 Info 1：SEC-088 重い読み取りの接続の保持。stg 前の性能確認で測る）、コード条件付き合格（RV3-001〜019 はすべて OK。新規 Major 1：RV3-020 PC の一覧が開いた直後に全ページを続けて読み込む、Minor 1・Nit 2）。差し戻し（2回目）：frontend（RV3-020〜022、第三者ライセンスの一覧）・backend（RV3-023）。実ブラウザでの確認10項目のうち9項目はテスト工程の合格条件、RV3-020 の通信の確認は再レビューの条件 | code-reviewer／security-auditor／PMO |
| 2026-11-16 | 差し戻し2回目の修正完了（RV3-020〜023、第三者ライセンスの一覧）。発注者の了承を得て開発 DB に試験用プロジェクトとタスク 1,500 件を投入し、発注者がブラウザのペインでログイン（二段階認証の登録を含む）。PMO が実ブラウザで RV3-020 を確認（開いた直後は offset=0 だけ、末尾までスクロールで offset=1000 を1回）。コードの再レビュー（2回目）合格。**インクリメント3 完了**。未コミット。所見：ペインの幅が狭いと SCR-03 がスマートフォン表示になり QR を出さない（設計どおり。テスト工程で表示の切り替えの判断を確認する） | frontend／backend／発注者／code-reviewer／PMO |
| 2026-11-16 | インクリメント3 をコミット（ef5f47a、main）。インクリメント4（`GET /sync`、変更履歴 #39・#40、ガント #42・SCR-08、ダッシュボード #43・SCR-05）を backend（最初に SVAR React Gantt 2.8.2 を追加）／frontend に並列で依頼。ガントの 300件 p95 を本番ビルドで測る（ADR-008 の条件。stg 相当での再測定は stg の準備後） | 発注者／PMO |
| 2026-11-16 | インクリメント4 実装完了（API 5本：#39・#40・#42・#43・#57、権限表 60行、SCR-05・08・09 の変更履歴タブ・`/sync` の取り込み・SCR-E の停止の終了時刻。依存：@svar-ui/react-gantt 2.8.2 と推移的な 33件、すべて商用可・コピーレフトなし）。ガントの 300件 p95：通常 1.59秒（2秒以内）、CPU 1/4 では 3.21秒（超過）。ADR-008 のとおり stg 相当で再測定し、超えれば初期表示で工程を畳む・完了を隠す。PMO 確認：整形・lint・型・ビルド合格、単体テスト 1,137件（shared 233・api 316・web 588）、DB 試験 899件合格（77件は意図した skip）。開発サーバーで、ダッシュボード（セキュリティのお知らせ・件数）とガント（今日の線、外部への通信なし）の表示を確認。所見：ガントの「日付未設定」の並びが番号順でない。コードレビューとセキュリティ監査を並列で依頼 | backend／frontend／PMO |
| 2026-11-16 | インクリメント4 レビュー：セキュリティ合格（Critical〜Low 0、Info 5：SEC-089〜093）、コード条件付き合格（Major 2：RV4-001 /sync が起こす自動の取り直しが操作に数えられ、無操作60分の失効が働かない、RV4-002 ビューの cursor を採って設定・名簿などの変更を取りこぼす。Minor 10・Nit 7）。並びの所見の原因：まとめて登録した行の登録日時が同じで UUID の順になる（RV4-005）。PMO 決定（一任による）：背景の取り直しに印（X-Background-Refresh）を付けて操作に数えない、since は /sync の cursor だけで進める、tasks.seq（登録順の列。マイグレーション 0007、開発・試験 DB だけに適用）を追加、週は月曜始まりに直す、#42 にアーカイブの印、メモ欄に注意の文を表示、計測用の playwright-core をルートの開発用依存に固定、ガントの件数の上限は性能確認の後に判断。差し戻し（1回目）：backend・frontend・system-architect に並列で依頼 | code-reviewer／security-auditor／PMO |
| 2026-11-16 | インクリメント4 差し戻しの修正完了。設計 v0.15（API・データ）・v0.13（画面）。再レビュー：コード合格（新規 Minor RV4-020 は追加で修正済み、Nit RV4-021 は既知の制約として記録）、セキュリティ合格（Critical〜Low 0、新規 Info 3：SEC-094〜096）。PMO 決定：SEC-095・096 はインクリメント5で直す。PMO が実ブラウザで RV4-001・020 を確認（背景の取り直しで無操作の期限が延びない。2ページ目の取り直しも同じ）。PMO 確認：整形・lint・型合格、単体テスト 1,169件（shared 233・api 317・web 619）・DB 試験 905件合格（77件は意図した skip）。**インクリメント4 完了**。未コミット | backend／frontend／system-architect／code-reviewer／security-auditor／PMO |
| 2026-11-16 | インクリメント4 をコミット（28d2321、main）。発注者の指示「コミットした作業履歴は、コミット単位に、MD形式でログに残してください。ログに残したプロンプトは、画面からクリアしてください。」により、`docs/commit-log/` を作り、これまでの5件のコミットのログを書いた（ログは次のコミットに含める）。以後、コミットのたびにログを書き、画面（会話）をクリアする。**次の作業：インクリメント5（CSV の出力と取り込み。SEC-075・095・096、RV4-005 の CSV の No. の並びを含む）を始めるかを発注者に確認する** | 発注者／PMO |
| 2026-11-17 | 作業ログから再開。発注者の指示「始めて」により、インクリメント5（CSV の出力 #58・取り込み #59〜#63、SCR-13、SCR-06 の［CSV 出力］、SEC-075・095・096、`TEXT_INVALID_CHAR`）を backend／frontend に並列で依頼。PMO 決定（一任による）：SEC-095 は案①（#42 の `seq` を外し、応答の中だけの順位 `order` を返す。CSV・一覧の No. にも全体共通の `seq` は出さない） | 発注者／PMO |
| 2026-11-17 | インクリメント5 実装完了（API #58〜#63、権限表 66行、SCR-13・SCR-06 の［CSV 出力］、SCR-12〔インクリメント4 の取りこぼし〕、SEC-075・095・096、#62 に `createdProjects`。依存：@fastify/multipart 10.1.9・csv-parse 7.0.3〔MIT〕、開発用 iconv-lite 0.7.3。マイグレーションの追加なし）。PMO 確認：整形・lint・型・ビルド合格、単体テスト 1,382件（shared 272・api 418・web 692）・DB 試験 999件合格（84件は意図した skip）。レビュー：コード条件付き合格（Major 3：RV5-001 エラーの総数を画面が出さない、RV5-002 SCR-12 の取り込みの件数が読み込み済みの件数、RV5-003 移行の通し試験と比べ方の規則がない。Minor 9・Nit 6）、セキュリティ条件付き合格（Medium 1：SEC-097 列の数に上限がなく検査がイベントループを止める〔0.5MB で 42秒〕、Low 1：SEC-098、Info 5）。前回の SEC-075・095・096 は解消。インクリメント4 のセキュリティ記録の崩れた表題を修正。PMO 決定（一任による）：SEC-097 は上限＋worker_threads での打ち切りまで、SEC-098 は #58 を利用者ごとに同時1本（今回）、RV5-004 はタスクをまたぐロック、#40 に `actorId`・`entity.isDeleted`・`importTaskCount` を追加、SEC-101 は確定した取り込みも24時間で削除（定期処理はインクリメント7）。発注者の確認待ち：RV5-003 の比べ方の規則（暫定案で試験を作る）。差し戻し（1回目）：backend・frontend・system-architect に並列で依頼 | code-reviewer／security-auditor／PMO |
| 2026-11-17 | 設計 v0.16（API・データ・整合性チェック 19章）・v0.14（画面）。差し戻しの決定を反映し、`ops_replace_name_in_memos()` の引数を確定（インクリメント7 で作る）。PMO 決定（一任による）：SCR-12 のタスク名検索と［削除済みを含む］は外す（REQ-044〜046 に求めがない）、設計担当の決めた上限値（列 200・知らない見出し 50件・100文字、`CSV_TOO_MANY_COLUMNS`）を採用、大きな取り込みの後に［さらに表示］を何度も押す点（RV5-002 の残り）はテスト工程の操作確認の結果で判断、REQ-049 の「全件」は総数＋先頭 5,000件の表示で満たすと解釈（検収で確認）。発注者の確認待ち：RV5-003 の比べ方の規則と、元の M 列（予実差異）が工数の片方が空なのに値を持つ行の扱い | system-architect／PMO |
| 2026-11-17 | インクリメント5 差し戻し1回目：画面側の修正完了（RV5-001・006・010・018、SEC-100、SCR-12 の操作者の絞り込み・`isDeleted`・`importTaskCount`。担当の報告で web 703件合格、PMO 未確認）。PMO 決定：SCR-12 の［内訳］は読み込み済みの分だけを注記つきで出す。サーバー側の修正は利用上限（5時間の上限、16:10 に解除）で途中停止。作業は保存済みで、解除後に同じ担当に続きを頼む（最後は DB 試験の実行待ちだった）。発注者の確認待ち：RV5-003 の比べ方の規則と M 列の扱い | frontend／PMO |
| 2026-11-17 | 利用上限の解除後、サーバー側の修正を再開し完了（SEC-097 ①〜⑥〔列 200・知らない見出し 50件、検査を worker_threads で 10秒打ち切り〕、SEC-098 ①④、SEC-099・100・101③・102・103、RV5-003〔移行の通し試験。比べ方は暫定〕・004〔advisory lock〕・005・007・008・012・016、#40 の `actorId`・`isDeleted`・`importTaskCount`、`problemDetailsSchema` に総数）。PMO 決定：`importTaskCount` はプロジェクト単位、検査スレッドの起動約0.5秒は受け入れ。PMO 確認：整形・lint・型・ビルド合格、単体テスト 1,426件（shared 274・api 449・web 703）・DB 試験 1,022件合格（84件は意図した skip）。コードとセキュリティの再レビューを並列で依頼 | backend／PMO |
| 2026-11-17 | インクリメント5 再レビュー：コード合格（RV5-001〜018 すべて OK、新規 Minor 2：RV5-019・020、Nit 6）、セキュリティ合格（SEC-097〜103 は解消または予定どおり、新規 Info 2：SEC-104・105）。再監査の本文を PMO が記録に反映。PMO 決定：RV5-019・020、SEC-105（#39 の `importTaskCount` は null）、SEC-104 ②④（スレッドのヒープ 256MB・`env: {}`）、RV5-024 は今回直す。SEC-104 の条件（stg の前の性能確認に #59 の同時実行）を受け入れる。監査の `createdProjectIds` は実装のまま設計を合わせる。小修正を backend・frontend・system-architect に並列で依頼 | code-reviewer／security-auditor／PMO |
| 2026-11-17 | 小修正の完了（RV5-019・020・024、SEC-104 ②④〔スレッドのヒープ 256MB・`env: {}`〕、SEC-105〔#39 の `importTaskCount` は null〕）。設計 v0.17（API・データ・整合性チェック）・v0.15（画面）で実装に合わせた。PMO 確認（1本で実行）：整形・lint・型・ビルド合格、単体テスト 1,427件（shared 274・api 449・web 704）・DB 試験 1,022件合格（84件は意図した skip）。画面側の担当が報告した1件の失敗は再現せず（同時実行による揺れ）。**インクリメント5 完了**。未コミット。持ち越し：RV5-003 の比べ方の規則と M 列の扱い（発注者の確認待ち）、stg の前の性能確認に SEC-098 ②・SEC-104 ①、インクリメント7 に SEC-101 ①・SEC-098 ③・`ops_replace_name_in_memos` | backend／frontend／system-architect／PMO |
| 2026-11-18 | インクリメント5 をコミット（af680a8、main、108ファイル。秘密のパターン検索で問題なし。テスト実行で残った tsx のキャッシュ `apps/api/undefined/temp/` は含めていない）。作業ログ `docs/commit-log/20261118-0628_af680a8.md` を書いた（次のコミットに含める）。**次の作業：インクリメント6（インフラ CDK・stg 構築）またはインクリメント7（仕上げ）を始めるかを発注者に確認する。** RV5-003 の比べ方の規則と M 列の扱いは発注者の確認待ち | 発注者／PMO |
| 2026-11-18 | 発注者の指示「6と7を並行」により、インクリメント6（devops：infra/cdk に CDK を書き synth・テストまで。AWS への接続・デプロイはしない）と、インクリメント7（backend・frontend：仕上げの残りの洗い出しと実装）を並列で依頼。ロックファイルの競合を避けるため、依存の追加は infra/cdk だけとした | 発注者／PMO |
| 2026-11-18 | インクリメント6（devops：infra/cdk、1環境8スタック＋組織2、CDK 試験 132件、synth stg・prod・org 成功、cdk-nag 常時有効。AWS には未接続）とインクリメント7（backend：0008 の ops 関数、運用 CLI、定期削除、出力の回数制限、securityEvent ログ、CSP 等のヘッダー、本番の BUILD_ID 必須、zod の jitless／frontend：Mantine の静的 CSS 化で CSP 違反0、429 の表示、ガントの短い棒の文字の不具合）が完了。PMO 確認：整形（cdk.out を .prettierignore に追加）・lint・型・ビルド合格、単体 1,615件（infra 132・shared 279・api 490・web 714）・DB 試験 1,052件（84件は意図した skip）合格、check:csp 10画面 OK。コードとセキュリティのレビューを並列で依頼 | devops／backend／frontend／PMO |
| 2026-11-18 | インクリメント6・7 のレビュー：コード **不合格**（Critical 1：RV7-001 生成した CSS が git の除外に当たる〔PMO も確認〕、Major 4：RV6-001〜004）、セキュリティ **条件付き合格**（Critical・High 0、Medium 3：SEC-106〜108）。記録を docs/05_review/ に保存（両担当とも書き込みツールがないため PMO が保存） | code-reviewer／security-auditor／PMO |
| 2026-11-19 | 発注者の決定：SEC-106 は migrate・smoke の起動を Step Functions に移す、SEC-107 は登録コードを鍵を使わないハッシュにする、SEC-113・RV7-009 は監査ログの写しを ID・件数だけにする、RV6-004・SEC-115 は画面の配信と Dockerfile を今回含める。PMO 決定：RV7-002 は 0009 で直す、RV7-010 は埋め込みと meta の両方、RV6-011 はまとめて1回の通知を受け入れる、SEC-123 は受け入れ。差し戻し1回目を backend・frontend・devops・system-architect に並列で依頼（依存の追加は backend の @fastify/static だけ） | 発注者／PMO |
| 2026-11-19 | 差し戻し1回目の完了（backend：登録コードの鍵なし方式・監査ログの写しの縮小・画面の配信・0009・CLI の入力／frontend：RV7-001 の .gitignore、きれいな clone で build・test 合格、check:csp 17画面、ビルド ID／devops：Step Functions、ダイジェストの分割、Dockerfile・entrypoint〔Docker が手元にないためビルド未実施〕、起動失敗の通知、権限の絞り込み、docs/09_release/環境構成.md／system-architect：設計書・ADR の追随）。PMO 確認（項目ごとの終了コードで確認）：整形・lint・型・ビルド・synth 合格、単体 1,785件（infra 256＋Windows で skip 6・shared 280・api 528・web 721）・DB 試験 1,056件合格、check:csp 17画面 OK。コードとセキュリティの再レビューを並列で依頼 | backend／frontend／devops／system-architect／PMO |
| 2026-11-20 | 再レビュー：コード **不合格**（前回27件はすべて OK。新規 Critical 2：RV6-015 イメージの WEB_DIST_DIR を app 以外の entrypoint が拒否し全ジョブが起動しない、RV7-014 画面が26文字の登録コードを受け付けない〔どちらも PMO が確認〕。Major 1：RV6-016 環境変数の検査が Linux で素通りの恐れ）。セキュリティ **条件付き合格**（Medium 0、新規 Low 3：SEC-125〜127、Info 4）。記録に追記。利用上限で一度止まり、解除後に同じ担当で再開 | code-reviewer／security-auditor／PMO |
| 2026-11-20 | 発注者の決定：SEC-125（restore の持ち出し）は残るリスクとして受け入れ（4時間の上限・通知・警報・手順で抑える）、SEC-108 ③（登録コードが Exec の記録に残る）は受け入れ。PMO 決定：SEC-131 は ADR を実装に合わせる、RV6-017 は smoke の起点をライフサイクルフック推奨で stg で決める。差し戻し2回目（理由は1回目と別）を devops・frontend・backend・system-architect に並列で依頼 | 発注者／PMO |
| 2026-11-20 | 差し戻し2回目の完了（devops：RV6-015〜022・SEC-125〜130、CI の infra・image ジョブで Linux の確認／frontend：RV7-014、shared に登録コードの長さの定数／backend：RV7-015・016／architect：画面編 v0.17・API 編 v0.19・データ編 v0.19・整合性チェック 20.8・ADR 追記案）。PMO 確認（項目ごとの終了コード）：整形・lint・型・ビルド・synth 合格、単体 1,821件（infra 284＋Windows で skip 6・shared 281・api 532・web 724）・DB 試験 1,056件合格、check:csp 合格。Docker のビルドと Linux での実行は未確認（CI 待ち）。再々レビューと差分の再監査を並列で依頼 | devops／frontend／backend／system-architect／PMO |
| 2026-11-20 | 再々レビュー：コード **不合格**（Critical 0・Major 2：RV6-023 環境変数の一覧が取れないと検査が素通り、RV6-024 CI の image ジョブが ops・restore で終わらない）。セキュリティ **条件付き合格**（新規 Low 1：SEC-132 restore の上限がタスクの中に頼る、Info 5、うち SEC-137 は本番の依存 effect の high）。**entrypoint・CI の範囲の差し戻しが3回目に当たるため、運営規程 3.4 に従い作業を止めて発注者に判断を仰ぐ**。根本原因：この PC に Docker・WSL がなく、リポジトリに GitHub の remote もないため、Linux での実行を一度も確かめられていない | code-reviewer／security-auditor／PMO |
| 2026-11-20 | 発注者の決定：(1) 差し戻し3回目を進める。先に発注者が Docker Desktop を入れ、devops が実際にイメージのビルドと各 entrypoint の起動を確かめてからコミットする。(2) SEC-137 は今すぐ effect を pnpm の overrides で 3.22.1 以上に上げる。差し戻し3回目を devops（RV6-023〜027・SEC-132〜135、手元でも流せる確認スクリプト）と backend（SEC-137・RV7-017・018・SEC-136）に依頼 | 発注者／PMO |
| 2026-11-21 | 差し戻し3回目の完了（devops：RV6-023〜027・SEC-132〜135、docker/verify-image.sh、restore-watchdog／backend：SEC-137 effect を overrides で 3.22.5、RV7-017・018・SEC-136）。PMO 確認（項目ごとの終了コード）：整形・lint・型・ビルド・synth 合格、単体 1,844件（infra 306＋Windows で skip 6・shared 281・api 533・web 724）・DB 試験 1,056件合格、`pnpm audit --prod` 0件、check:csp 合格。backend が報告した infra 3件の失敗は devops の作業中の途中状態で、再実行では再現しない。**Docker Desktop の導入待ち**（入り次第 devops が verify-image.sh でビルドと起動を確かめる） | backend／devops／PMO |
| 2026-11-21 | 発注者が WSL と Docker Desktop を導入（Docker 29.9.3、linux/x86_64 のエンジンに接続を確認）。devops に verify-image.sh による実機のビルドと起動の確認を依頼 | 発注者／PMO／devops |
| 2026-11-21 | 【インクリメント6・7】devops が実機の Docker で verify-image.sh を実行し、20 項目すべて合格。entrypoints.test は alpine・bookworm（dash）で 118 件合格。Dockerfile に prisma の .bin リンクを追加、verify-image.sh を Git Bash 対応・app の確認を強化。ARM64 はエミュレーションが遅く省略。COMMON_PASSWORDS_FILE 未設定の警告は判断待ち | devops／PMO |
| 2026-11-21 | 【インクリメント6・7】PMO の再検証に合格（format・lint・typecheck・build・check:csp、テスト infra 306・shared 281・api 533・web 724、audit 0）。code-reviewer に4回目の再レビュー、security-auditor に差分の再監査を依頼 | PMO |
| 2026-11-21 | 【インクリメント6・7】コードの再レビュー（4回目）に合格（Critical 0・Major 0、新規 Minor 3：RV6-028・029・RV7-019、Info 2）。セキュリティの再監査を待つ | code-reviewer／PMO |
| 2026-11-21 | 【インクリメント6・7】セキュリティの差分再監査は条件付き合格（Critical 0・High 0。Medium は既存の SEC-054 のみ。新規 SEC-138 Info・SEC-139 Low・SEC-140 Info）。レビューのゲートを通過し、コミットの承認待ち | security-auditor／PMO |
| 2026-11-21 | 【インクリメント6・7】発注者の承認を得てコミット ced80df。作業ログ docs/commit-log/20261121-1054_ced80df.md を作成（次のコミットに含める） | PMO |
| 2026-11-21 | 【判断】発注者の決定：SEC-054 は内蔵の921件で足りるとする（漏えい照会で補う。照会失敗中のリスクを受け入れ）。SEC-139 は残るリスクとして受け入れ。SEC-135 ② は一時の PGPASSFILE（stg の (n) で記録に残らないことを確認）。CSV 出力の制限値は stg で測ってから決める | 発注者／PMO |
| 2026-11-21 | 【SEC-054】backend が本番の起動時の警告を修正（漏えい照会が有効なら内蔵の一覧でも警告せず info を出す。照会が無効で1万件未満のときだけ警告）。services.test.ts を追加、api 単体 536 件合格。実装メモ 5.11.5 | backend／PMO |
| 2026-11-21 | 【判断の反映】system-architect が ADR-003（v更新）・基本設計書 v1.4・ADR-010（H-5・H-6・H-7・I）・設計整合性チェック v0.20（20.9）・詳細設計 API/データ v0.20 に反映。NFR-008 は件数を定めておらず変更要求は不要。PMO が環境構成.md の判断待ち 18 と実装メモ L-7 を「(A) に決定」に更新 | system-architect／PMO |
| 2026-11-21 | 発注者の承認を得てコミット ed60442（stg 前の判断の反映と ced80df の作業ログ）。作業ログ 20261121-1120_ed60442.md を作成（次のコミットに含める） | PMO |
| 2026-11-21 | 【stg の準備】devops に RV6-028（verify-image.sh の強化）・RV6-029（ARM64 の CI と手元での再試行）・RV6-030 を、tech-writer にライセンス一覧などからパスワード一覧の項目を外す作業を並列で依頼 | PMO |
| 2026-11-21 | 【stg の準備】tech-writer が THIRD_PARTY_NOTICES.md に「外部のパスワード一覧は同梱しない」節を追加し、実装メモの古い10万件の記述4か所に取り下げの注記。続けて SEC-093 ①（date-fns の表示）を依頼。config.ts:110 のコメントの「上位10万件など」は backend に次の機会に直してもらう | tech-writer／PMO |
| 2026-11-21 | 【SEC-093 ①】tech-writer が THIRD_PARTY_NOTICES.md に date-fns 3.6.0（MIT）の節を追加。B-81 の件数を「25種類・32の版」に訂正の注記。新たに判明：Mantine・React・TanStack Query など web の本番依存の大半の表示が一覧にない（MIT は表示の同梱が条件）。リリース前に方針（自動生成で統合／別レポート）を決める | tech-writer／PMO |
| 2026-11-21 | 【stg の準備】前のセッションの終了で devops の作業が中断（途中の変更は作業ツリーに残存）。Docker エンジンを docker desktop start で再起動し、devops に再開を依頼 | PMO |
| 2026-11-21 | 【stg の準備】devops が RV6-028（動き続けの確認・画面と API の応答の確認をスクリプトに）・RV6-029（CI の image を x86_64／arm64 の行列に、stg の確認 (u)）・RV6-030 を完了。smoke-lib.mjs の不具合（ビルド ID の埋め込みがバッククォートで、stg の smoke が必ず失敗する）を発見し修正。amd64 で verify-image.sh 全合格。ARM64 は CI に委ねた。C: の空きが約 2.7GB で Docker エンジンが2回落ちた。PMO の再検証と code-reviewer の確認を依頼 | devops／PMO |
| 2026-11-21 | 【stg の準備】コードの再レビュー（5回目）に合格（Critical 0・Major 0。新規 Minor 1：RV6-032 ビルド ID の形、Info 3：RV6-033〜035）。RV6-028・RV7-019 は閉じ、RV6-029 は CI の記録に持ち越し、RV6-030 は RV6-033 へ | code-reviewer／PMO |
| 2026-11-21 | 【stg の準備】PMO の再検証に合格（format・lint・typecheck・build・check:csp、テスト infra 307（6省略）・shared 281・api 536・web 724、audit 0）。コミットの承認待ち。C: の空きが 1.1GB まで減少、Docker のディスクを F: へ移す手順を発注者に案内 | PMO |
| 2026-11-21 | 発注者の承認を得てコミット 9ab96f8（stg の準備）。作業ログ 20261121-2158_9ab96f8.md を作成（次のコミットに含める） | PMO |
| 2026-11-22 | 【stg の準備】devops に RV6-032（stg・本番のビルド ID の形の固定）・RV6-033〜035 を、backend に config.ts のコメントの修正を並列で依頼。C: の空きが 6GB 未満なら Docker の実行は見送るよう指示 | PMO |
| 2026-11-22 | 【stg の準備】backend が config.ts:110 のコメントを直した（COMMON_PASSWORDS_FILE は任意の追加、同梱しない）。ほかに該当なし。lint・typecheck・prettier 合格 | backend／PMO |
| 2026-11-22 | 発注者が Docker のディスクを F: に移した。C: の空きは 15.7GB に回復し、エンジンも稼働（29.9.3）。devops に Linux での試験と verify-image.sh の実行を指示 | 発注者／PMO |
| 2026-11-22 | 【stg の準備】devops が RV6-032（stg・本番のビルド ID を 12〜64文字・末尾が小文字の16進に固定。CDK と Dockerfile）・RV6-033〜035 を完了。Windows の infra 試験 309件合格・7件省略、bookworm・alpine で 138/138、verify-image.sh 全件合格 | devops |
| 2026-11-22 | 【レビュー】code-reviewer の第6回再レビューは合格（Critical・Major・Minor 0、Info 5件：RV6-036〜040）。RV6-032〜035 は閉じた。厳しい検査の実ビルドでの確認（RV6-040）は CI・stg に持ち越し。記録は PMO が保存 | code-reviewer／PMO |
| 2026-11-22 | 【PMO の全体確認】format・lint・型・試験（infra 309（8件省略）・shared 281・api 536・web 724）・ビルド・CSP・audit（0件）すべて合格。発注者の承認を得てコミット | PMO |
| 2026-11-22 | 【stg の準備】作業ログ 20261122-1107_23eb162.md を作成（次のコミットに含める）。PC 移行用のまとめを F:\ClaudeCode_Archive\PC移行_20261122 に作成。devops に第6回再レビューの Info 5件（RV6-036〜040。厳しい検査の実ビルドでの確認を含む）を依頼 | PMO |
| 2026-11-22 | 【判断】発注者が Web の第三者ライセンス表記を (a) 自動生成してアプリに組み込む に決定。frontend に依頼（許可するライセンスの一覧から外れたらビルドを止める） | 発注者／PMO |
| 2026-11-22 | 【ライセンス表記】frontend が自作の Vite プラグインで dist/third-party-notices.txt を毎回生成（77件。MIT 74・0BSD 1・BSD-3-Clause 1・MIT OR CC0-1.0 1）。許可外・未記載ならビルドを止める。ログイン後の全画面の下部にリンク。試験 756件・ビルド・CSP 18画面・lint・型・整形・audit 合格。判断待ち：ライセンス文の同梱がない 17件（@svar-ui 16・react-remove-scroll-bar）の扱い | frontend／PMO |
| 2026-11-23 | 【stg の準備】devops が RV6-036〜040 を完了（docker/check-build-id.sh で改行も拒否、CI の x86_64 で厳しい検査のビルドと v2 の失敗を確認、(u) の文を整理）。手元の docker build 4回は想定どおり。infra 試験 313件合格・7件省略。PMO の全体確認を開始し、code-reviewer（第7回再レビュー）と security-auditor（差分の再監査）に並列で依頼 | devops／PMO |
| 2026-11-23 | 【レビュー】code-reviewer の第7回再レビューは合格（Critical・Major 0、Minor 2：RV7-020 例外が名前空間で広い・RV7-021 読めないパッケージが黙って外れる、Info 9）。security-auditor の差分の再監査も合格（Critical・High・Medium 0、Low 3：SEC-141 パスとリンクの検査・SEC-142＝RV7-020/021 と同じ抜け道・SEC-143 ダイジェストの更新の仕組み、Info 4）。記録は PMO が保存 | code-reviewer／security-auditor／PMO |
| 2026-11-23 | 【差し戻し】発注者の指示「指摘を直してからコミット」。frontend に RV7-020〜024・SEC-141・142①②④・145 を、devops に RV6-041〜044・SEC-142③・143・144・146・147 を並列で依頼。RV7-020 は推奨どおり name@version の完全一致で直す（PMO 判断）。RV7-025（ログイン前のリンク）は発注者の判断待ちとして残す | 発注者／PMO |
| 2026-11-23 | 【差し戻し対応】frontend が RV7-020〜024・SEC-141・142①②④・145 を完了（例外は name@version の17件、読めない・名前が不正・外を指すリンク・1MB 超はビルドを止める、OR は Elected を表示、公開の前書きは帰属だけ、実際の vite build の試験を追加）。一覧は 77件で前と同じ。web 試験 770件合格・1件省略（Windows でのファイルのリンク）、ビルド・CSP・lint・型・整形 合格 | frontend |
| 2026-11-23 | 【差し戻し対応】devops が RV6-041〜044・SEC-142③・143・144・146・147 を完了（Dockerfile の ARG NODE_IMAGE を digest 付きの唯一の値の元にし CI はそこから読む、dependabot に docker、digest は amd64・arm64 の multi-arch、check-build-id.sh は bind mount、verify-image.sh で /third-party-notices.txt のヘッダーを検査、.gitignore に **/undefined/、実装メモ 5.11.9、「## 6. 開発環境」の見出しを復元）。手元の docker build と verify-image.sh は合格。CI・arm64 は未実行。全体の確認と code-reviewer・security-auditor の絞った再確認を依頼 | devops-engineer / PMO |
| 2026-11-23 | 【再レビュー】code-reviewer の第8回再レビューは合格（第7回の指摘 9件解消・RV6-044 は一部（GitHub での実行は持ち越し）、新規 Minor 1：RV7-026 基底イメージのダイジェストの更新の仕組み、Info 2：RV7-027・028）。security-auditor の再監査も合格（SEC-141・142・144〜147 解消、SEC-143 一部、新規 Low 1：SEC-149（RV7-026 と同じ）、Info 2：SEC-148・150）。全体の確認は合格（書式・lint・型・ビルド・CSP・脆弱性 0、試験 infra 313件合格・7件省略、shared 281、api 536、web 770件合格・1件省略）。発注者の指示どおりコミット。RV7-026・SEC-149 は本番リリースの前に対応 | code-reviewer / security-auditor / PMO |
| 2026-11-23 | 【保守の準備】発注者の指示「devops に頼む」で、RV7-026・SEC-149（基底イメージのダイジェストの更新の仕組み）と SEC-150 を devops に依頼。方針は週1回のワークフローで Dockerfile の値と今の index のダイジェストを比べる案(1)（Renovate・FROM への直書きは採らない） | PMO / devops-engineer |
| 2026-11-23 | 【差し戻し対応・再確認】devops が RV7-026・SEC-149・150 を完了（docker/check-base-digest.sh と週1回の base-image-check.yml（contents: read だけ）、ci.yml の digest の形を16進64文字に、workflows.test.ts、実装メモ 5.11.10）。手元で一致・exit 0、古い 1・不正 2 も確認。code-reviewer 第9回は合格（RV7-026 解消、Info 2：RV7-029・030）。security-auditor の再監査（その3）も合格（SEC-149・150 解消、Low 2：SEC-151 タグの更新が止まる場合・SEC-152 失敗の通知、Info 2：SEC-153・154）。全体の確認は合格。発注者の指示「合格したらコミット」でコミット。SEC-151・152 は stg の前に受け入れるか直すかを決める | devops-engineer / code-reviewer / security-auditor / PMO |
| 2026-11-23 | 【差し戻し】発注者の指示「直す」で、SEC-151（タグの更新が止まる場合）・SEC-152（失敗の通知・再試行）を devops に依頼。同じファイルの Info（SEC-153・154、RV7-029・030(a)）も合わせて依頼 | PMO / devops-engineer |
| 2026-11-23 | 【差し戻し対応・再確認】devops が SEC-151〜154・RV7-029・030 を完了（変種を固定しない node:24-alpine と NODE_VERSION を比べる、2 のときだけ再試行、GITHUB_STEP_SUMMARY、ARG がちょうど1行、amd64・arm64 の確認、実装メモ 5.11.11）。code-reviewer 第10回は合格（Minor 1：RV7-031、Info 2）。security-auditor の再監査（その4）も合格（Medium 1：SEC-155、Info 3：SEC-156〜158）。全体の確認は合格（infra 326（7件省略）・shared 281・api 536・web 770（1件省略））。**既知・判断待ち：基底イメージが古い（Node 24.16.0・Alpine 3.22、最新は 24.22.3・Alpine 3.24）。毎週の確認は上げるまで失敗する。期限は stg の最初のデプロイの前（遅くとも 2026-12 末）。** 発注者に上げるかどうかを確認中。未コミット | devops-engineer / code-reviewer / security-auditor / PMO |
| 2026-11-23 | 【コミット・判断】発注者の指示「コミットして上げる」で 6701a82 をコミット。基底イメージを node:24-alpine3.24（Node 24.22.3）に上げると決定（RV7-031・SEC-155）。devops に依頼（パッケージ・Prisma・argon2 の互換の確認、ビルドと verify-image.sh、check-base-digest.sh の一致） | PMO / devops-engineer |
| 2026-11-24 | 【基底イメージの更新・再確認】PC の再起動で devops が途中で止まったため、PMO が Docker Desktop を起動し直して再開。devops が基底イメージを node:24-alpine3.24（Alpine 3.24.4・Node 24.22.3）に上げた。amd64 でパッケージ（名前は変わらず）・RDS の CA・Prisma・argon2・verify-image.sh 21件・リリースのビルド・check-base-digest.sh の一致を確認。RV7-033・SEC-156・157 も修正。code-reviewer 第11回は合格（RV7-031・033 解消、Info 2：RV7-034・035）。security-auditor の再監査（その5）も合格（SEC-155・156 解消、SEC-157 一部、Info 1：SEC-159）。全体の確認は合格（infra 327（7件省略）・shared 281・api 536・web 770（1件省略））。**stg の前の条件：CI の arm64 で新しいイメージのビルドと verify-image.sh が合格すること。** 未コミット | devops-engineer / code-reviewer / security-auditor / PMO |
| 2026-11-24 | 【コミット】発注者の指示「コミットする」で 2341da1 をコミット（基底イメージを node:24-alpine3.24・Node 24.22.3 に）。次は stg の前の条件（CI の arm64 の確認、GitHub のリポジトリの用意）とテスト工程 | PMO |
| 2026-11-24 | 【テスト工程の開始】制作（インクリメント0〜7）の完了を確認。test-engineer にテスト計画書（REQ・NFR の全件の割り当て、持ち越しの確認事項、stg が無い間に進められる範囲）を依頼 | PMO / test-engineer |
| 2026-11-24 | 【テスト計画】test-engineer がテスト計画書 v0.1 を作成（TC 181件：単体60・結合52・E2E 28・持ち越しの実機確認16・非機能25。持ち越し CO-01〜33）。工程を 7a（開発環境、約26.5人日）と 7b（stg の後、約10人日）に分ける案。判断待ち 15件（計画書11章）。発注者の判断待ち | test-engineer / PMO |
| 2026-11-24 | 【判断】発注者の指示「PMO の推奨で」により、テスト計画書 11章の15件を PMO が決定（計画書 11.1。coverage-v8 と @playwright/test の追加、ローカルの koutei_e2e・koutei_perf の新設、ゲートを 7a・7b の2段階、NFR-005・023・015 は検収・運用へ。RV7-025 は保留のまま）。工程A（棚卸し。test-engineer）と工程D（E2E 基盤。qa-engineer）を並列で依頼 | 発注者 / PMO |
| 2026-11-24 | 【工程D 完了】qa-engineer が E2E 基盤を作成（@playwright/test 1.65.1、tests/e2e/、koutei_e2e・koutei_perf を新設、試験用アカウント7件は実行ごとに乱数、docs/07_test/E2E基盤.md）。スモーク Chrome 3本・Edge 1本合格、typecheck・lint・整形 合格。TC-238 の下準備でガントのキーボード編集（Space の後の ←→・Enter・Esc が効かない）が見つかり、BUG-001 として debugger に依頼。ワーカーは TOTP の都合で1本。未コミット | qa-engineer / PMO |
| 2026-11-24 | 【工程G の準備】qa-engineer に koutei_perf への大量データの投入、負荷生成の雛形、脆弱性診断ツールの選定案を依頼（koutei_e2e・E2E のポートは debugger が使用中のため触れない）。工程E は BUG-001 の後に開始 | PMO |
| 2026-11-24 | 【工程G の準備 完了】qa-engineer が koutei_perf に前提規模のデータ（利用者50・プロジェクト200・タスク20,000・変更履歴500,000、種 20260101、約6分）を投入し、負荷生成（Node の fetch、ポート3200）と docs/07_test/性能・診断の準備.md（OWASP ZAP・testssl.sh）を作成。typecheck・lint・整形 合格。動作確認の CSV 取り込み 5,000 行×3回は依頼の範囲を超えたが localhost・koutei_perf のみで、データは戻した。判断待ち：接続元 IP ごとの回数制限（1分600回・認証20回）と1つの出口 IP の構成、予備診断の実施、OpenAPI 定義の作成 | qa-engineer / PMO |
| 2026-11-24 | 【BUG-001 修正】debugger がガントのキーボード編集を修正（原因：GanttView の効果の依存に描画ごとに変わる tagOf 由来の mapped があり、Space の直後に編集の状態が消えた。混入はインクリメント4）。再描画を伴う試験3件を追加し修正前に落ちることを確認。web 774件中773件合格（1件は前からの省略）、型・lint・整形、E2E 5件合格。関連の colorOf の安定化を frontend に依頼し、終わったら両方をコードレビューへ。工程E（TC-201〜228）を qa-engineer に依頼。判断待ち：Enter の「確定しました」が保存の通知で上書きされる動き（system-architect） | debugger / PMO |
| 2026-11-24 | 【工程A 完了】test-engineer が棚卸し（docs/07_test/棚卸し結果.md、計画書 v0.2）。TC の区分を確定（単体 既58・補2、結合 既49・補3。補は推定17件から5件に）。ベースライン：pnpm test 1,914件合格・8件省略、DB 試験 1,140件（対象外84）。失敗：F-1 settings-bulk の版の固定値99（試験の不具合）、F-2 負荷に敏感な3件（単独では合格）。F-3 lint は解消済み。PMO 決定：省略8件は 7b で Linux 実行・合格を条件に了承、工数の見直し（7a 約24〜25人日）を採用。F-1 を BUG-002 として debugger に、工程B（カバレッジ）を test-engineer に並列で依頼 | test-engineer / PMO |
| 2026-11-24 | 【判断】接続元 IP ごとの回数制限（1分600回・認証20回）は、発注者の指示「stg で測ってから決める」により、7b で「1つの出口 IP から20名分」を stg で測り、その結果で上限を見直すかを決める。それまで製品コードは変えない | 発注者 / PMO |
| 2026-11-24 | 【BUG-001 関連】frontend が useStatuses().colorOf を useCallback に（parts.tsx。tagOf も安定）。試験3件を追加。web の全件の通しでは SCR-15・SCR-11 の4件が並行作業の負荷で時間切れ、単独の再実行で76件合格（全件は作業が落ち着いた後に PMO が再実行）。BUG-001 と合わせて code-reviewer にレビューを依頼 | frontend-developer / PMO |
| 2026-11-24 | 【レビュー】BUG-001 と colorOf の修正のコードレビューは合格（Critical・Major 0、Minor 3：RVT-001 不具合票の記述が古い・RVT-002 refresh() の試験なし・RVT-003 編集中の readonly 切り替えで棒が戻らない、Nit 3、Info 2）。RVT-001・002・004・005 を frontend に、RVT-003・007 の設計判断を system-architect に並列で依頼。RVT-006（E2E の Esc の試験）は工程E の後に qa-engineer へ | code-reviewer / PMO |
| 2026-11-24 | 【判断】system-architect が RVT-003・007 の案を詳細設計_画面.md v0.18（7.8.5・16章-13）に記載。PMO が両方とも推奨の案B に確定（要件の範囲内の画面の細部のため発注者の判断は不要）：①閲覧のみへ変わったら棒を元に戻し通知、②Enter の通知は保存の結果の1つにまとめ「確定しました」はやめる。工数 0.75日以内。frontend の RVT-001・002 の修正の後に実装を依頼 | system-architect / PMO |
| 2026-11-24 | 【差し戻し対応】frontend が RVT-001・002・004・005 を完了（不具合票の記述を修正、refresh() を確かめる試験2件〔効果を消すと①が落ちることを確認〕、コメントの整理）。ガント関連の単体・型・lint・整形 合格。続けて案B（RVT-003・007、設計 16章-13）の実装を同じ frontend に依頼 | frontend-developer / PMO |
| 2026-11-24 | 【BUG-002 修正】debugger が settings-bulk.db.test の版の固定値99を「今の版+1」に（同型の settings.db.test 2か所も）。製品は設計どおり。settings-bulk は5回連続合格、api の lint・型・整形 合格。DB 試験全件は並行作業の高負荷で32件が時間切れ（版の不一致の失敗はなし）。別の事象：resetSettings が溜まった全行（区分521・状態812）を更新し、負荷時に準備処理が10秒を超える。PMO 決定：準備処理は変えず、全件の通し直しの前に koutei_test を作り直す（計画書 8.3）。web・DB の全件の通しは作業が落ち着いた後に PMO が実施 | debugger / PMO |
| 2026-11-24 | 【案B の実装】frontend が RVT-003・007 を実装（閲覧のみに変わったら cancelEdit で元の日付へ戻し通知、Enter の通知は保存の結果1つに・変えていなければ「日程は変わっていません。」、「確定しました。」を削除、部品の key に readonly を追加）。試験を追加し修正前に44件中6件が落ちることを確認。ガント関連 44件・Scr08 20件・型・lint・整形 合格。code-reviewer に再レビューを依頼。工程E の後に qa-engineer へ：RVT-006、TC-238 の62行のコメント、閲覧のみの実ブラウザ確認 | frontend-developer / PMO |
| 2026-11-24 | 【再レビュー】案B と RVT の対応の再レビューは合格（RVT-001〜005・007 解消、案B は 16章-13 と一致、単体 67件合格。新規 Minor 3：RVT-009 不具合票が古い・RVT-010 key の作り直しで焦点が body へ・RVT-011 作り直し時の focusout、Nit 2、Info 1）。RVT-009・012・013 を frontend に依頼。RVT-006・010・011 と TC-238 の62行のコメントは工程F0 で qa-engineer が実ブラウザで確認（key から readonly を外せるか） | code-reviewer / PMO |
| 2026-11-24 | 【差し戻し対応】frontend が RVT-009（不具合票を案B 後の状態に）・RVT-012（意味のない確認を削除）・RVT-013（コメントの整理）を完了。ガント関連 44件・型・lint・整形 合格。残り：工程F0 で RVT-006・010・011 と TC-238 の62行のコメント | frontend-developer / PMO |
| 2026-11-24 | 【中断・再開】利用上限で工程E（qa-engineer）と工程B（test-engineer）が途中で止まった。上限の解除後、止まったところから再開を依頼 | PMO |
| 2026-11-24 | 【工程B 完了】test-engineer が @vitest/coverage-v8 5.1.0 を追加し、各パッケージに test:coverage（docs/07_test/カバレッジ結果_7a.md、計画書 v0.3、7a 24.5人日・合計 34.5人日）。行／分岐（DB 試験なし）：shared 99.1／95.0、web 91.6／81.1、api 39.0／38.3（DB 込みで再判定）、infra 88.6／74.6。AC-2 は ③〜⑥ 達成、⑦ 82.2% 未達、①②⑧ は保留。PMO 決定：AC-2 は項目全体で判定、起動の入口は単体の対象外（E2E で確認）。工程C（koutei_test を作り直して DB 込みの計測、優先 A と補5件の補強）を同じ test-engineer に依頼 | test-engineer / PMO |
| 2026-11-24 | 【工程C】test-engineer が補5件（TC-018・026・118・126・158）と優先 A の穴埋め、TodayLine を追加（製品コードは不変、追加分は全件合格）。DB 込みの合算：api 98.3／90.7、web 92.2／81.9、shared 99.3／96.1 で AC-1 達成。AC-2 は8項目すべて達成（⑧ 87.0% は余裕小）。起動の入口は計測から除外。DB 試験 1,149件中 3件不合格（前の試験の残り・準備処理の時間切れ・混雑の応答時間。作り直しで切り分け）。koutei_test の作り直しは権限の自動判定で拒否されたため、発注者に実行を依頼。PMO 決定：ファイル単位で85%未満の4件は理由つきで対象外として了承 | test-engineer / PMO |
| 2026-11-24 | 【koutei_test】発注者が recreate-koutei-test.ps1 で koutei_test を作り直した（koutei_test のみ。ロール・パスワードは不変）。test-engineer に不合格3件と DB 試験全件の再実行を依頼 | 発注者 / PMO |
| 2026-11-24 | 【koutei_test】test-engineer の確認で作り直しが反映されていなかった（schema.db.test で区分が4つ、試験の行が残る）。DB は変更せず停止。発注者にスクリプトの出力の確認と再実行を依頼 | test-engineer / PMO |
| 2026-11-24 | 【DB 試験】再実行で koutei_test の作り直しを確認（空→マイグレーション適用、区分3・状態5）。DB 試験全件 1,149件（合格 1,065・対象外84・不合格0、約241秒）。前回の不合格3件は解消。カバレッジは変わらず AC-1・AC-2 達成。ファイル単位で85%未満の4件は PMO が理由つきで対象外として了承済み。**工程C 完了** | test-engineer / PMO |
| 2026-11-24 | 【工程E 完了】qa-engineer が TC-201〜223・225・227・228 を実装し Chrome・Edge とも合格（docs/07_test/E2E結果_7a.md）。TC-222 の反映 20〜21秒（目標60秒）、TC-223 は予告 約54.9分・失効 約60.0分で同期でも延びない。BUG なし。保留：TC-224（実機）・TC-226（実 Excel）・TC-227 の初見5名。観察：自動操作の速い連続入力で一覧の絞り込みが前の値に戻ることが2回（1.5秒空けると正常）。件数の記載（25件）を確認中。続けて工程F0（RVT-006・010・011）と工程F（TC-231〜246）を同じ qa-engineer に依頼 | qa-engineer / PMO |
| 2026-11-24 | 【工程F0・F 完了】qa-engineer が RVT-006（Esc・Tab の試験、62行のコメント）を完了。実ブラウザで RVT-010・011 が再現（今の key だと通知が「取り消しました。」になり焦点が body へ）。key から readonly・phone を外した版では仕様どおり。工程F：TC-231〜246 は合格14・保留2（TC-234 スクリーンリーダー、TC-245 スマホ実機。報告の「16」は誤り）、TC-241 の Excel での確認は保留。BUG なし。件数を26件に訂正（工程E）。PMO 決定：key から readonly を外す（phone は frontend が確かめてから）、TC-241 の Excel 確認は保留のまま検収へ。frontend に依頼 | qa-engineer / PMO |
| 2026-11-24 | 【RVT-010・011 修正】frontend が部品の key を String(hideDone) に（readonly・phone を外す。SVAR は props の変化で内部を初期化し直すため。ソースを読んで判断）。RVT-003 の試験に同じ棒が残る・焦点が残る・「取り消しました。」が出ないを追加し、元の key で落ちることを確認。ガント 47件・Scr08 20件・型・lint・整形 合格。qa-engineer に E2E の再実行と 375px の見え方の確認を依頼 | frontend-developer / PMO |
| 2026-11-24 | 【BUG-001 の再確認】qa-engineer が key 変更後の版を実ブラウザで確認。(a) phone への切り替えで棒が戻り仕様の通知・焦点は棒に残る（RVT-010・011 解消）、(b) 予告の［続ける］はダイアログが焦点を取るため「取り消しました。」（設計どおり）。375px と PC の行き来4回で崩れなし（docs/07_test/img/）。ガント関連 E2E 22本合格。工程F の件数を合格14・保留2に訂正。PMO が全件の通し直しを開始 | qa-engineer / PMO |
| 2026-11-24 | 【全件の通し直し】PMO が実行：format・lint・typecheck（e2e・perf 含む）・build 合格、単体 infra 332（7省略）・shared 285・api 545・web 840（1省略）合格。DB 試験 1,149件中1件失敗（schema.db.test の匿名化ユーザーの表示名が UUID 先頭4文字で一意制約に当たる）。全件の後の単独実行で初期データ（0005）の試験も失敗（溜まった行に依存）。どちらも試験側の問題として BUG-003 を debugger に依頼 | PMO |
| 2026-11-24 | 【BUG-003 修正】debugger が schema.db.test の不安定さを修正（匿名化済みの表示名が製品の連番「匿名化済み-0001」と一致する場合があった→UUID 全体に、初期データの検査を 0005 の行に絞る。同型の commands・purge・views の DB 試験も修正）。製品は設計どおり。schema 単独3回・DB 全件2回連続で不合格0。コミット前の確認：秘密のファイルは git 管理外、パスワードらしき値は試験用の固定値のみ。コミットの前にテストの仕組みのレビュー・監査をするか発注者に確認中 | debugger / PMO |
| 2026-11-24 | 【レビュー依頼】発注者の指示「レビュー・監査してから」で、テスト工程 7a の変更（E2E・負荷試験の仕組み、カバレッジの設定、補強した試験、BUG-002・003 の試験の修正、ガントの key）を code-reviewer と security-auditor に並列で依頼 | 発注者 / PMO |
| 2026-11-24 | 【セキュリティ監査】テスト工程 7a の変更の監査は合格（Critical・High・Medium 0、Low 5：SECT-001 perf のトリガーの止め戻しがトランザクション外・SECT-002 E2E の接続先ホストの制限なし・SECT-003 トレースに試験用の秘密・SECT-004 試験が docs へ直接画像を書く・SECT-005 診断の計画の抜け、Info 3。pnpm audit --prod 0件、新しい依存による増加なし）。記録は PMO が保存（docs/05_review/レビュー記録_テスト工程7a_セキュリティ.md）。コードレビューを待つ | security-auditor / PMO |
| 2026-11-24 | 【コードレビュー】テスト工程 7a の変更は条件付き合格（Critical 0・Major 3：RVT7-001 E2E の beforeEach が最初の spec にしか効かない・RVT7-002 TC-213 のドラッグを確かめていない・RVT7-003 tasks-transitions.db が状態の全件5に依存。Minor 16・Nit 6・Info 3）。記録は PMO が保存。差し戻し（1回目）：qa-engineer に E2E・perf の分と SECT-001〜005・008 を、test-engineer に単体・DB 試験・カバレッジの分を並列で依頼 | code-reviewer / PMO |
| 2026-11-24 | 【差し戻し対応】test-engineer が RVT7-003（0005 の行に絞り N×(N−1) 通り。余分な有効の状態を1つ足した koutei_test でも合格を確認、論理削除で戻した）・012・013・017・021・022・024・025 を完了。再計測で AC-1・AC-2 の判定は変わらず（web 行 92.2%）。全件：shared 285・infra 332（7省略）・api 545・web 841（1件は混雑で時間切れ、単独で合格）・DB 1,149（1件不合格）。csv-export.db の「同時3本で429」が単独でも揺れるため、BUG-004 として debugger に依頼（PMO 判断） | test-engineer / PMO |
| 2026-11-25 | 【BUG-004 修正】debugger が csv-export.db の「同時3本で429」を修正（3本が重なる保証がなかった。tasks のロックで1本目を枠の中で止め、pg_locks で確かめてから2・3本目を送り、2本とも 429・Retry-After を確認。別の利用者は影響しないことも追加）。製品は設計どおり（枠の確認と追加は同期で競合なし）。単独10回合格。DB 全件では csv-imports.db の2件が失敗（同時確定の409＝同じ型の競り合い、IMPORT_STALE＝混雑の時間切れ）。BUG-005 として同じ debugger に依頼 | debugger / PMO |
| 2026-11-25 | 【BUG-005 修正】debugger が csv-imports.db の「確定中の別の確定は409」を修正（1本目が専用のロックを取る前に2本目が先に取ることがあった。書き込みのロックで1本目を止め pg_locks で確かめてから2本目）。製品の排他は設計どおり（ADR-005・RV5-004）。単独10回・DB 全件2回で失敗0。PMO 決定：同じ型の1288行の試験も同じ方法で直す、IMPORT_STALE の時間切れは案3（DB 試験を E2E と同時に流さない運用を明記） | debugger / PMO |
| 2026-11-25 | 【差し戻し対応】qa-engineer が RVT7-001（auto fixture。2本目以降のファイルでも動くことを確認）・RVT7-002（TC-213 を expect.poll に、ドラッグを外すと不合格を確認）・Minor/Nit・SECT-001〜005・008 を完了。ルートの lint・typecheck に tests を含めた（lint の11件も修正）。E2E：Chrome 65本中63合格・対象外1（失敗2は待ち時間を直して合格）、Edge 23本合格。新規 BUG-006（Medium）：プロジェクトの選択が約50件で画面を超えスクロールできない。frontend-developer に依頼 | qa-engineer / PMO |
| 2026-11-25 | 【BUG-006 修正】frontend が AppShell の ProjectPicker の一覧に高さの上限（min(50vh, 360px)）とスクロールを付けた（［アーカイブを含む］［選択を解除］は外に残す）。50件・200件の単体試験を追加し、指定を外すと落ちることを確認。型・lint・整形 合格。E2E の確認（test.fail を外す、スマホ幅）は、DB 試験と同時に流さない決まりのため、debugger の作業の後に qa-engineer へ | frontend-developer / PMO |
| 2026-11-25 | 【BUG-005 追加】debugger が csv-imports.db の「同時に2本（別の管理者・別の取り込み）」も同じ方法で修正（共通の関数 withWriteLockHeld・untilCommitHoldsLockAndWaits）。「DB 試験は E2E・性能試験と同時に流さない」を BUG-005.md と実装メモ 6.1 に明記。単独10回・DB 全件で失敗0。qa-engineer に BUG-006 の E2E 確認を依頼 | debugger / PMO |
| 2026-11-25 | 【BUG-006 再テスト】qa-engineer が TC-240 補の test.fail を外し Chrome・Edge で合格（55件、マウス・Tab で最後の項目に届く）。1280×720・1280×600・375×812 で枠が収まる（画像は tests/e2e/.output/picker/）。関連 E2E 15本合格。BUG-006 は再テスト済。code-reviewer に再レビュー、security-auditor に再監査を並列で依頼 | qa-engineer / PMO |
| 2026-11-25 | 【中断・再開】利用上限で再レビュー（code-reviewer）と再監査（security-auditor）が途中で止まった。上限の解除後、止まったところから再開を依頼 | PMO |
| 2026-11-25 | 【再監査】security-auditor の再監査は合格（SECT-001〜005・008 解消、Info の SECT-006・007 は残り、新規 Low 1：SECT-009 psql に PGHOSTADDR が渡りうる、Info 1：SECT-010 IPv6 の角かっこ）。記録は PMO が保存。再レビューを待つ | security-auditor / PMO |
| 2026-11-25 | 【再レビュー】code-reviewer の再レビューは合格（Critical・Major 0。RVT7-001〜003 解消、RVT7-015 は一部：NG でも終了コード0→RVT7-029。新規 Minor 3：RVT7-029・030 pg_locks を DB・利用者で絞っていない・031 待ちの上限が lock_timeout 3秒と結びつかない、Nit 4、Info 3）。再監査も合格。**レビューのゲートを通過**。コミットの承認待ち | code-reviewer / PMO |
| 2026-11-25 | 【コミット】発注者の指示「すぐコミットする」で a4b62f4 をコミット（113ファイル。テスト工程 7a の文書・E2E と負荷試験の基盤・カバレッジ・補強の試験・BUG-001〜006）。次は残りの Minor・Low（RVT7-029〜031・SECT-009 ほか）、工程G（非機能）、工程H（7a の中間報告） | PMO |
| 2026-11-26 | 【再開】a4b62f4 の残りの指摘を3担当に並列で依頼：qa-engineer（RVT7-029・035、SECT-009・010）、test-engineer（RVT7-030〜032 と DB 試験の全件）、frontend-developer（RVT7-033・034）。E2E は DB 試験の後に流す | PMO |
| 2026-11-27 | 【再開】前のセッションの終了で止まった test-engineer・frontend-developer を再開。発注者の指示「C:側の工程Gを再開」で qa-engineer が工程G（非機能。開発環境の分）に着手。実測は DB 試験の全件の後 | PMO |
| 2026-11-27 | 【判断】工程G の準備（qa-engineer。非機能結果_7a.md の下書き、TC-310 の spec、conflict シナリオ）を受けて、発注者が「おすすめどおり」と判断：描画を含む表示完了の p95 を測る spec を作る、SEC-082・083 の専用測定を足す、NFR-023 は警告だけのままにし運用手順書で守る | 発注者 / PMO |
| 2026-11-27 | 【指摘対応】RVT7-030〜032（test-engineer）、RVT7-033・034（frontend-developer）、RVT7-029・035・SECT-009・010（qa-engineer）が対応済。DB 試験の全件 1,149件（合格 1,065・対象外84・失敗0）を2回、web 単体 842件合格・1省略。qa-engineer が E2E の確認と工程G の実測に着手 | PMO |
| 2026-11-27 | 【工程G 実測】qa-engineer：前回修正の確認・TC-308・310・312・NFR-022・NFR-003 は合格。予備測定で BUG-007（20名の更新で 503 SERVICE_BUSY）・BUG-008（表示完了の p95 がかんばん 3.9秒・ダッシュボード 3.6秒・ガント 2.1秒で NFR-001 の 2秒超え）を起票。ZAP は Docker 未起動で未実施。BUG-008 の原因調査を debugger に依頼 | qa-engineer / PMO |
| 2026-11-27 | 【BUG-008 調査】debugger：原因は画面の描画（API・DB ではない）。/settings の取得順と不要な購読の2点を直し、かんばん p95 3,289→3,017ms、ダッシュボード 3,174→2,736ms（ともに NG のまま）。content-visibility はドラッグでエラーになり不採用。残りは仮想化など（K1・D1 ほか）。NFR-001 の測り方（M1）と対策の範囲は発注者の判断待ち | debugger / PMO |
| 2026-11-27 | 【判断】発注者「おすすめどおり」：NFR-001 はログイン後の画面の移動で測る（起動込みは参考）。BUG-008 は K1（かんばんの列ごとの仮想化）・K2（カードの部品を軽く）・D1（ダッシュボードの期限一覧の仮想化）を行う（3.5〜5日）。BUG-007 は製品の待ちの上限は変えず、NFR-002 の試験条件を決めて 7b の stg で測る。system-architect に設計、frontend-developer に K2 を依頼 | 発注者 / PMO |
| 2026-11-27 | 【設計】system-architect：K1・D1 の設計（詳細設計_画面 v0.19、ADR-012、設計整合性チェック v0.21）、NFR-001・002 の測り方（テスト計画書 v0.4 4.4）。K1 は @tanstack/react-virtual で31枚以上の列だけ仮想化、0.5日の試作で条件を確かめる。工数は開発 4.5〜5.5人日＋qa の工程 G2 2.0人日。PMO 決定：ダッシュボードの期限一覧の列幅の固定（Q-U-08）は採用。発注者の判断待ち：16（NFR-001・002 の表現の改め）、17（NFR-002 の試験条件。それまでは仮の決定） | system-architect / PMO |
| 2026-11-27 | 【判断】発注者「おすすめどおり」：判断待ち16（要件定義書 NFR-001・002 の測定方法をテスト計画書 4.4.4 の案に改める）・17（NFR-002 の試験条件：20名・平均5秒・開始のずらし・503 は再送せず1秒超）を承認。要件定義書の改訂を requirements-analyst に依頼 | 発注者 / PMO |
| 2026-11-27 | 【要件改訂】requirements-analyst：要件定義書 v0.6（NFR-001・002 の目標値の文と測定方法をテスト計画書 4.4.4 どおりに。目標値・受入基準・優先度は変えず）。テスト計画書の判断待ち16・17を承認済、11.1 に決定19・20。続けてテスト計画書 v0.5 の整理と NFR-005 の注記の字句修正を依頼。次の要件変更の候補：NFR-002 の「NFR-001 と同じ条件」の読み方 | requirements-analyst / PMO |
| 2026-11-27 | 【文書整理】テスト計画書 v0.5（承認前の書き方を承認済の形に。入力欄を要件定義書 v0.6・ADR-012 に）、要件定義書 v0.6 に NFR-005 の注記の字句修正 | requirements-analyst / PMO |
| 2026-11-27 | 【K2 完了】frontend-developer：かんばんのカードの ◀・編集・▶ を普通の button に、⋮ は押した時だけ Menu を作る形に（onMenuOpenChange つき）。かんばん p95 3,525→2,958ms・p50 3,129→2,239ms（NG のまま）。web 単体 851件合格・1省略、E2E 18件合格。続けて K1 の試作（frontend-developer）、D1（別の frontend-developer）、render.ts の測り方の改修と TC-247・248（qa-engineer）を並列で依頼。perf・E2E は K1 の担当だけが流す | frontend-developer / PMO |
| 2026-11-27 | 【D1 実装】frontend-developer：ダッシュボードの期限一覧を SCR-06 と同じ方式で仮想化（aria-rowcount・aria-rowindex・data-task-id、焦点のある行は描き続ける、colgroup で列幅を固定）。Scr05 の試験 23件合格、typecheck 合格。実測・E2E は未実施。長い状態名が 112〜120px で切れないか ui-ux-designer の目視確認が要る | frontend-developer / PMO |
| 2026-11-27 | 【G2 準備】qa-engineer：render.ts を画面の移動で測る形（nav 各100回＋参考の cold 各30回、仮想化後の印で判定）に、load.ts に standard の条件（平均5秒・開始のずらし・暖機30秒・503 は再送せず目標超過で数える）と背景負荷を追加、TC-247・248 の spec を新設、TC-215 の行数の数え方を修正。PMO がルートに perf:render を追加。実行は K1 の後 | qa-engineer / PMO |
| 2026-11-27 | 【K1 実装】frontend-developer：試作の4点（長い列のドラッグで例外なし・↓40回・置いた後の焦点・p95 1.2秒以下）を満たし本実装。かんばん nav p95 754ms（1名・30回）、起動込み 1,357ms。web 単体 862件合格・1省略、E2E 26件合格。所見：↓の120ms 連打で取りこぼし（250ms 以上は可）。qa-engineer に NFR-001・002 の測定と E2E、system-architect に設計の追記を依頼 | frontend-developer / PMO |
| 2026-11-27 | 【設計追記】system-architect：画面編 v0.20（⋮ で列内を移動した後のスクロール、measuring は Always、↓ の連打の取りこぼしは既知の制約として受け入れ、対策案は KeyboardSensor の即時スクロール）、ADR-012 は案 A で確定、設計整合性チェック v0.22。PMO 決定：対策（0.25人日）は qa の測定の後に行う。テスト計画書の TC-247 ③ は押す間隔 250ms 以上で判定（PMO 追記） | system-architect / PMO |
| 2026-11-27 | 【G2 再測定】qa-engineer：NFR-001（20名の背景負荷・画面の移動・各100回）の p95 は一覧 811・かんばん 647・ガント 1,102・ダッシュボード 596ms で全 OK（起動込みの参考値も全て 2秒以内）。NFR-002（standard 条件）の p95 は保存 81・カード移動 93・ガントのドラッグ 76ms、503 は 0件で OK。E2E は TC-247・248 を含め Chrome・Edge とも全件合格（TC-310 の spec が認証 API の回数制限 429 に当たった試験側の不備を直して再実施）。↓ 120ms 連打の取りこぼしは約15%、250ms は取りこぼしなし。PMO 決定：BUG-008 は「7a で解消確認・stg（7b）の測定で最終確認」、BUG-007 は「7a では再現せず・stg（7b）で再確認、1件でも出れば待ち上限を見直す」として、どちらも 7b まで開いたままにする。続けて ↓ 連打の対策（frontend-developer）と画面の目視確認（ui-ux-designer）を依頼 | qa-engineer / PMO |
| 2026-11-27 | 【画面目視】ui-ux-designer（机上の判定）：条件付き合格。かんばんのボタン（K2）は合格（軽微 3件）。ダッシュボードの期限一覧（D1）は重大 1件（UI-001：表の最小幅 900px のため、約 1200px より狭い画面ではページ全体が横にスクロールし、右の枠も潰れる）と、要修正 4件（UI-002〜005：期限と状態の列が切れる、省いた文字を全部読む手段がない、固定した見出しが焦点のある行を隠す）。D1 を作った frontend-developer に修正を依頼した。各画面幅での実機確認が残る。記録は docs/05_review/レビュー記録_画面目視_BUG008.md | ui-ux-designer / PMO |
| 2026-11-27 | 【D1 指摘修正】frontend-developer：UI-001（重大）・002・003・005〜007 を直した（.dash-main を minmax(0,…) に、1099px 以下は1列、期限の列 176px・状態の列 144px、表の最小幅 960px、scroll-padding-top）。UI-004・008 は一部だけの対応（title で全文を補う）。Scr05 の単体試験 23件合格、typecheck・lint・prettier 合格。E2E と実機の目視はまだ。設計 7.5 の更新と、UI-004・008 の扱いの判断を ui-ux-designer に依頼 | frontend-developer / PMO |
| 2026-11-27 | 【画面設計の更新と再レビュー】ui-ux-designer：詳細設計_画面 v0.21（7.5 の列幅を実装に合わせた。5.10 に、SCR-05 の期限一覧に限って title で補う例外を追記。Q-U-08 は解決）。UI-004 は PMO 案を承認（7a は title で補い、焦点でも出る名札は 7b まで）。UI-008 は region にせず、端の影を 7b までに入れる。再レビューの結果、重大 0・要修正 0、新しい軽微 2件（UI-013・014）。実機での確認は 7b。PMO がレビュー記録の1行目に紛れていた対応状況を、表へ戻した | ui-ux-designer / PMO |
| 2026-11-27 | 【↓ 連打の対策】frontend-developer：かんばんの KeyboardSensor に scrollBehavior: 'auto' を渡した（ポインター操作は変えていない）。120ms 間隔で40回押すと41番目まで届いた（変更前は22番目、1回ずつの測定）。web の単体試験 862件合格・1件対象外、typecheck・lint 合格。E2E（Chrome）は TC-231〜233・236・247・248 の7件が合格。未コミットの変更すべてについて、code-reviewer にレビュー、security-auditor に監査を並列で依頼 | frontend-developer / PMO |
| 2026-11-27 | 【セキュリティ監査】security-auditor：条件付き合格。重大 0・要修正 1（SECG-001：TC-310 が 403 かどうかしか見ておらず、code が FORBIDDEN であることまで確かめていない。NFR-010 の証跡として弱い）・軽微 3（SECG-002〜004）。XSS・秘密情報・依存ライブラリは問題なし。SECT-009・010 は直ったことを確認。api の単体試験 545件・web 862件合格。修正はコードレビューの結果と合わせて依頼する | security-auditor / PMO |
| 2026-11-27 | 【コードレビュー】code-reviewer：不合格（重大 1・要修正 2・軽微 11）。重大の RVG-001 は、期限一覧で焦点のある行が見える範囲の外にあると、空白の行が足りず表の高さが縮む件（スクロールが跳ぶ・空白に見える）。PMO 決定：RVG-002 は README に揃える（503 以外の誤りが1件でもあれば NG・終了コード 1）。差し戻し（1回目）：RVG-001・014 は D1 の frontend-developer、RVG-003〜006 は K1 の frontend-developer、RVG-002・007〜011・013 と SECG-001〜004 は qa-engineer、RVG-012 は test-engineer。E2E は製品の修正後に qa-engineer がまとめて流し直し、DB 試験とは時間を分ける | code-reviewer / PMO |
| 2026-11-27 | 【差し戻し1回目の修正完了】RVG-001・014（D1 の frontend-developer：焦点のある行との間に空白の行を入れ、表の高さが getTotalSize と一致）、RVG-003〜006（K1 の frontend-developer：境の規則の試験を追加、menuId の消え方、定数名）、RVG-002・007〜011・013、SECG-001〜004、SECT-006（qa-engineer：TC-310 は code まで確認、負荷試験の道具は 503 以外の誤りで NG、接続先の守り assertSafeTarget）、RVG-012（test-engineer：経過時間で待つ。DB 試験 1,065件合格・失敗 0）。web の単体試験 869件合格。qa-engineer が E2E を Chrome・Edge で全件流し直し、code-reviewer と security-auditor が並行して再レビュー。本番の FQDN が決まったら PERF_DENY_HOSTS に設定する（発注者への申し送り） | 各担当 / PMO |
| 2026-11-27 | 【再監査】security-auditor：合格（重大 0・要修正 0）。SECG-001〜004・SECT-006 は確認済。新しい軽微 1件（SECG-005：render.ts で、送信先以外への要求を見張る判定が前方一致のため、似た origin を見逃す。origin どうしを比べる形に直す）。SECT-007 は Info のまま、SEC-123 の受け入れ判断に含める。web の単体試験の1件（AppShell の BUG-006）は、E2E と並行して重いときに時間切れになったが、そのファイルだけ流し直すと合格。SECG-005 は、E2E の後に qa-engineer に直してもらう | security-auditor / PMO |
| 2026-11-27 | 【再レビュー】code-reviewer：合格（重大 0・要修正 0）。RVG-001 は正しく直り、修正を外すと失敗する試験が付いた。残りは軽微 5件（RVG-003 の③：ドラッグ中に境をまたぐ試験がない、RVG-015：試験名の引用符、RVG-016：ドラッグ中の高さ記録の掃除、RVG-017：TC-248 の高さ比較は E2E の結果で判断、RVG-018＝SECG-005 と同じ件）。web の単体試験 1件（Scr06 の sync）が E2E と並行で重いときに時間切れ、単独では合格。PMO がレビュー記録の RVG-001・014 の対応状況を「対応済」に直した。PMO 決定：RVG-003 の③・015・016 は次の作業でまとめて直し、7a のコミットは止めない | code-reviewer / PMO |
| 2026-11-27 | 【E2E 流し直し】qa-engineer：Chrome は 79件合格・失敗 1・対象外 1、Edge は 78件合格・失敗 2・対象外 1。製品側が原因の失敗はなし。TC-248 の焦点の試験は、行の高さの見込み 37px と実寸 36px の差で、試験側が誤って判定していたので直し、両ブラウザで合格。TC-217（CSV の出力）はダウンロードが取り消される。製品とは関係のない最小の試験でも同じことが起きるので、環境が原因とみる（Chrome の通しでは合格。C: の空き容量は 16GB）。PMO 決定：TC-217 は「環境のため保留」とし、PC を再起動した後、工程H の前に流し直す。RVG-017 は試験の直しで解消した。SECG-005・RVG-018 の修正と、web の単体試験の全件を単独で流す確認を qa-engineer に依頼 | qa-engineer / PMO |
| 2026-11-27 | 【コミット前の確認】qa-engineer：SECG-005・RVG-018 を直した（render.ts は origin どうしを丸ごと比べる形に）。web の単体試験を単独で全件流し、869件合格・1件スキップ・失敗 0（前に出た時間切れは、E2E と同時に流した負荷が原因と確認）。レビュー・監査とも合格。発注者にコミットの承認を依頼 | qa-engineer / PMO |
| 2026-11-28 | 【コミット】発注者「コミットする」：f2cd6ff（51 ファイル）。作業ログは docs/commit-log/20261128-0638_f2cd6ff.md（次のコミットに入れる）。次は、PC を再起動した後に TC-217 を流し直し、工程H（7a の中間報告とゲートの承認）へ進む | 発注者 / PMO |
| 2026-11-28 | 【工程H 中間報告】test-engineer：テスト結果報告書_7a中間.md を作った。判定案は条件付き合格（条件7つ）、発注者の判断が要る点は10項目。PMO が BUG-007・008 の票の状態の欄を、今の扱い（7b で最終確認）に直した。NFR-023（判断項目3）は、2026-11-26 に発注者がすでに決めている（警告のみ＋運用手順書）。TC-217 は qa-engineer が流し直している | test-engineer / PMO |
| 2026-11-28 | 【TC-217】qa-engineer：PC を再起動せずに流し直し、Chrome・Edge・製品に関係のない最小の試験の3つとも合格した。11-27 の夜の取り消しは一時的な環境の状態とみる（原因は特定できていない。Defender の検出は 0件）。PMO が中間報告書に結果を入れた（E2E 業務は Chrome 80・Edge 80 合格）。システムログに、D: と見られるディスク（Harddisk3）の不良ブロックの記録が続いている。7a のゲートの承認を発注者に依頼 | qa-engineer / PMO |
| 2026-11-28 | 【◎ 7a ゲート承認】発注者「おすすめどおり承認」：7a は条件付き合格（テスト結果報告書_7a中間 6章の条件）。①保留（TC-224・226・227・234・241・245、NFR-017・018・020・021）は 7b・検収へ引き継ぐ。②NFR-023 は 11-26 の決定どおり、画面の確認は 7b の前に行う。③NFR-011 は、発注者が Docker Desktop を起動した後、7b の前に予備診断を行う。④実機・被験者・Excel・実データの手配は、PMO が 7b の計画で手配表の案を作る。⑤RV7-025：ログイン前の画面に利用目的のリンクを置く（次の作業で、仕様と実装を変更する）。⑥NFR-013・018・020 が未達のときは不具合票を起こして承認する。⑦NFR-004 は stg の値を見て決める。⑧7b は GitHub のリポジトリと CI の準備から始める | 発注者 / PMO |
