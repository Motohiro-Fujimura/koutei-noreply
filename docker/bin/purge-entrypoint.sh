#!/bin/sh
# purge：期限切れ・保持期間を過ぎたデータの削除。引数は `purge`、`purge --hourly`、`purge --targets <名前,…>` だけ。
# 対象の名前は apps/api/src/jobs/purge.ts の PURGE_TARGETS と同じ（変えるときは両方）。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

valid_targets() {
  # カンマ区切りで、すべて既知の名前（空の要素・重複の検査は jobs.js 側でも行う）
  rest=$1
  [ -n "$rest" ] || return 1
  case "$rest" in
    ,* | *, | *,,*) return 1 ;; # 空の要素は拒否
  esac
  while [ -n "$rest" ]; do
    item=${rest%%,*}
    case "$item" in
      change_histories | audit_logs | notices | sessions | login_throttles | csv_imports) ;;
      *) return 1 ;;
    esac
    case "$rest" in
      *,*) rest=${rest#*,} ;;
      *) rest="" ;;
    esac
  done
  return 0
}

ok=0
if [ "$#" -ge 1 ] && [ "$1" = "purge" ]; then
  case "$#" in
    1) ok=1 ;;
    2) [ "$2" = "--hourly" ] && ok=1 ;;
    3) [ "$2" = "--targets" ] && valid_targets "$3" && ok=1 ;;
  esac
fi
[ "$ok" -eq 1 ] || die "使い方：purge-entrypoint.sh purge [--hourly | --targets 名前,…]（それ以外の引数は拒否します）"

require_env_names "NODE_ENV DATABASE_URL LOG_LEVEL"
require_postgres_url DATABASE_URL
require_url_param DATABASE_URL "sslmode=verify-full" # RDS の証明書を検証する（RV6-020 b）

exec node "$here/../dist/jobs.js" "$@"
