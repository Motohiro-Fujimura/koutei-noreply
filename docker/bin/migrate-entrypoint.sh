#!/bin/sh
# migrate：マイグレーションの適用（`prisma migrate deploy`）。引数は `deploy` だけ。
# 起動するのは CDK が作る Step Functions だけ（ADR-010 追記案 F）。app_owner の接続文字列（MIGRATION_DATABASE_URL）だけを使う。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

[ "$#" -eq 1 ] && [ "$1" = "deploy" ] || die "使い方：migrate-entrypoint.sh deploy（それ以外の引数は拒否します）"
require_env_names "NODE_ENV MIGRATION_DATABASE_URL"
require_postgres_url MIGRATION_DATABASE_URL
# Prisma の接続は sslmode=require だけでは証明書を検証しない可能性がある。検証する指定を明示させる（RV6-020 a）
require_url_param MIGRATION_DATABASE_URL "sslmode=require"
require_url_param MIGRATION_DATABASE_URL "sslaccept=strict"

# 読み取り専用のルートで動かすため、書き込みは /tmp だけ。Prisma の接続は OpenSSL を使うため、RDS の CA を入れた束を渡す。
HOME=/tmp
XDG_CACHE_HOME=/tmp
CHECKPOINT_DISABLE=1 # Prisma のバージョン確認の外向き通信を止める（RV6-022）
SSL_CERT_FILE=/etc/ssl/certs/ca-bundle-with-rds.pem
export HOME XDG_CACHE_HOME SSL_CERT_FILE CHECKPOINT_DISABLE

cd "$here/../migrate" || die "migrate の作業場所がありません"
exec ./node_modules/.bin/prisma migrate deploy --config ./prisma.config.ts
