#!/bin/sh
# backup：夜間の論理バックアップ（pg_dump → 大阪の S3）。引数は `backup` だけ。app_backup の接続文字列だけを使う。
# 接続文字列には sslmode=verify-full が必須（RDS の CA で検証する。RV6-010）。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

[ "$#" -eq 1 ] && [ "$1" = "backup" ] || die "使い方：backup-entrypoint.sh backup（それ以外の引数は拒否します）"
require_env_names "NODE_ENV BACKUP_S3_BUCKET BACKUP_S3_REGION BACKUP_DATABASE_URL"
require_nonempty BACKUP_S3_BUCKET BACKUP_S3_REGION
require_postgres_url BACKUP_DATABASE_URL
case "$BACKUP_DATABASE_URL" in
  *sslmode=verify-full*) ;;
  *) die "BACKUP_DATABASE_URL に sslmode=verify-full が必要です" ;;
esac
case "$BACKUP_S3_BUCKET" in
  *[!a-z0-9.-]* | "") die "BACKUP_S3_BUCKET の形が正しくありません" ;;
esac
case "$BACKUP_S3_REGION" in
  ap-northeast-3) ;;
  *) die "BACKUP_S3_REGION は大阪（ap-northeast-3）だけです（NFR-025）" ;;
esac

HOME=/tmp
PGSSLROOTCERT=/etc/ssl/certs/rds-global-bundle.pem
AWS_PAGER=""
export HOME PGSSLROOTCERT AWS_PAGER

stamp=$(date -u +%Y%m%dT%H%M%SZ)
day=$(date -u +%Y/%m/%d)
file="/tmp/koutei-$stamp.dump"
key="logical/$day/koutei-$stamp.dump"
trap 'rm -f "$file"' EXIT

# カスタム形式（pg_restore で選んで戻せる）。ファイルの中身・接続文字列は表示しない。
# 引数の接続文字列は、このコンテナ内のプロセス一覧にだけ見える（backup は ECS Exec 無効）。libpq の PGDATABASE は URI を
# 展開しないため、PG* の環境変数には分解しない（RV6-022）。実行時の失敗は終了コード 1（検証の失敗の 2 と区別する）。
if ! pg_dump --format=custom --no-owner --file="$file" --dbname="$BACKUP_DATABASE_URL"; then
  printf '%s\n' "backup: pg_dump に失敗しました" >&2
  exit 1
fi
if ! aws s3 cp "$file" "s3://$BACKUP_S3_BUCKET/$key" --region "$BACKUP_S3_REGION" --only-show-errors; then
  printf '%s\n' "backup: S3 への保存に失敗しました" >&2
  exit 1
fi
printf '%s\n' "backup: 保存しました s3://$BACKUP_S3_BUCKET/$key"
