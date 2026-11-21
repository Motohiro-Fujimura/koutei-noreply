#!/bin/sh
# restore：復元の作業の入れ物（復元用ロールをタスクロールにして、VPC の中から論理バックアップを取得する。RV6-009）。
# 何も実行せず待つ。引数なし。環境変数は持たない。起動できるのは復元用ロール（ProdRestore・BreakGlass の2名の承認）だけ。
#
# 待ちには上限がある（SEC-125）：タスクの中の復元用ロールの資格情報は、作業者の手元の1時間のセッションの外にあるため、
# 長く残さない。3時間たつと警告の行を出し（アラームの元）、4時間で終了する。作業が終わったら、手順の最後で StopTask する。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

no_args "$#"
require_env_names "NODE_ENV"

sleep 10800
printf '%s\n' "restore: 稼働が3時間を超えました。作業が終わっていれば StopTask で止めてください（4時間で自動終了します）"
exec sleep 3600
