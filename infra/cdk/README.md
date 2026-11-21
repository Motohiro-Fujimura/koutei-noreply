# infra/cdk（AWS CDK）：Web版工程管理システム

| 版  | 日付       | 作成            | 状態                                                                                                                                       |
| --- | ---------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 0.2 | 2026-11-19 | devops-engineer | 差し戻し1回目の対応。**環境構成・手順・判断待ち・stg で確かめる項目は `docs/09_release/環境構成.md` に移した**（この README は案内と要点だけ） |
| 0.1 | 2026-11-18 | devops-engineer | 初版（インクリメント6）                                                                                                                     |

- **詳しい内容（環境の一覧・スタック構成・設定のキー・秘密情報・初回の手順・リリースとロールバック・監視・バックアップ・判断待ち・stg で確かめる項目）は [`docs/09_release/環境構成.md`](../../docs/09_release/環境構成.md)**。
- **安全の前提**：コマンドは **人が実行する**。本番（prod）への適用・デプロイは、release-manager と人の明示承認の後に限る。`cdk deploy`・`cdk bootstrap` の前に `cdk diff` を PMO へ提示する。synth・試験は **AWS に接続しない**。仮の値（`111111111111` など）は synth・試験専用（`allowPlaceholders`）。

## 要点

- スタック：`bootstrap-prereq`・`network`・`data`・`app`・`access`・`monitoring`・`backup-osaka`・`backup`（環境ごと）、`koutei-org-*`（組織）。
- **migrate・smoke は、CDK が作る Step Functions のステートマシンが起動する**（タスク定義は版の ARN に固定）。リリースのロール `gha-release-<env>` は `states:StartExecution`（と結果の参照）だけで、`ecs:RunTask`・migrate・smoke の PassRole・`RegisterTaskDefinition`・`UpdateService` を持たない（SEC-106・110）。
- **app 用とジョブ用でダイジェスト・ビルド ID を分ける**（`appImageDigest`・`jobsImageDigest`・`appBuildId`・`jobsBuildId`）。リリースは「段1：ジョブだけ新しい版で `cdk deploy` → migrate → 段2：app を新しい版で `cdk deploy`（ブルー/グリーン）→ smoke → 切り替え」（RV6-001）。
- **画面は API のコンテナが配信する**（`WEB_DIST_DIR=/app/web`）。イメージはリポジトリ直下の `Dockerfile`（多段・非 root の UID 10001・読み取り専用のルート・RDS の CA の束）、ファミリーごとの entrypoint は `docker/bin/*.sh`（許可した引数・環境変数だけ。それ以外は終了コード 2）。
- **`ops` に鍵を渡さない**（`ENROLL_CODE_HMAC_KEY` は app だけ。運用 CLI の登録コードは鍵を使わない方式。SEC-107）。`ops` は今までどおりシークレットを持たない。
- セキュリティ事象のアラーム `admin_event` は、**続いた操作を「まとめて1回」通知する**（状態の変化のときだけ。受け入れた制約。RV6-011）。個々の操作はダッシュボード・監査ログで確認する。
- 起動失敗（`TaskFailedToStart`）・Scheduler の失敗（DLQ・メトリクス）・成功の欠測を通知する（RV6-003）。

## 開発・検査のコマンド

```bash
pnpm --filter @app/infra run typecheck   # 型検査
pnpm --filter @app/infra run lint
pnpm --filter @app/infra run test        # 単体試験（assertions・entrypoint のシェルの試験。AWS に接続しない）
pnpm run infra:synth                     # stg・prod・組織を合成（cdk-nag つき。仮の値は synth 専用）
```

CI は `.github/workflows/infra.yml`（CDK。AWS の資格情報を使わない）と `ci.yml`（`csp`・`image`）。デプロイ・bootstrap・`cdk diff` は CI では行わない。cdk-nag の確認済みの構成パスのスナップショット（`test/__snapshots__/nag-acknowledged-*.txt`）が変わったときは、理由を確かめた上で `vitest run -u` で更新する。
