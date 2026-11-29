#!/bin/sh
# 負荷・診断の前の宛先の確認（ST-11・AR-03・AR-04）。製品・道具のコードは変えない。
# 使い方：  set -a; . tests/perf/stg-target.env; set +a; sh tests/perf/preflight.sh
# 終了コード 0：続けてよい／1：止める。負荷（load.ts・render.ts）・ZAP・testssl.sh の前に必ず実行する。
set -eu
LC_ALL=C; export LC_ALL   # tr・grep・sed の文字の扱いを環境の言語に依存させない（RVF-080）
set -f   # 拒否の一覧の要素に * などがあっても、glob を展開しない（SEC-197）

fail() { printf 'NG: %s\n' "$1" >&2; exit 1; }

# FQDN の許可の一覧（英小文字・数字・ハイフン・ドット。ラベルは英数字で始まり終わる。2 ラベル以上）
fqdn_re='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'

# 前後の空白・タブ・CR だけを除き、小文字にし、末尾の . を 1 つだけ除く（support.ts の normalizeFqdn と同じ。途中の空白は残る。SEC-205）
ws=$(printf ' \t\r')
norm() { printf '%s' "$1" | tr 'A-Z' 'a-z' | sed "s/^[$ws]*//; s/[$ws]*\$//" | sed 's/\.$//'; }

# 1 行だけで、許可の一覧に合うこと
valid_fqdn() {
  [ "$(printf '%s' "$1" | wc -l | tr -d ' ')" = "0" ] || return 1
  printf '%s' "$1" | grep -Eq "$fqdn_re"
}

deny="${PERF_DENY_HOSTS:-}"
stg_raw="${STG_FQDN:-}"

[ -n "$deny" ] || fail "PERF_DENY_HOSTS が未設定です（本番の FQDN が決まるまで、stg への負荷・診断は始めません。AR-04）"
[ -n "$stg_raw" ] || fail "STG_FQDN が未設定です（AR-03）"

stg=$(norm "$stg_raw")
valid_fqdn "$stg" || fail "STG_FQDN はホスト名だけにしてください（英数字・ハイフン・ドット。スキーム・ポート・パス・空白・記号なし）"

# 拒否の一覧の各要素を確認し、有効な要素を数える（0 件なら止める。SEC-190）
n=0
old_ifs=$IFS; IFS=','
for h in $deny; do
  h=$(norm "$h")
  [ -n "$h" ] || continue
  case "$h" in
    *'<'*|*'>'*|*example*|*invalid*|*localhost*) fail "PERF_DENY_HOSTS に仮の値があります。本番の FQDN だけを入れてください" ;;
  esac
  valid_fqdn "$h" || fail "PERF_DENY_HOSTS に、ホスト名として正しくない要素があります（英数字・ハイフン・ドットだけ。値は表示しません）"
  [ "$h" != "$stg" ] || fail "stg の FQDN が本番の拒否の一覧に入っています"
  n=$((n+1))
done
IFS=$old_ifs
[ "$n" -gt 0 ] || fail "PERF_DENY_HOSTS に有効な要素がありません（, や空白だけ）。本番の FQDN を入れてください"

printf '%s' "$stg" | grep -Eq '(^|[.-])(prod|production)([.-]|$)' && fail "STG_FQDN が本番を表す名前です"
printf '%s' "$stg" | grep -Eq '(^|[.-])(stg|staging|perf|test)([.-]|$)' || fail "STG_FQDN に stg・staging・perf・test がありません"

printf 'OK: 宛先 %s（本番の拒否 %s 件）。負荷は --allow-remote=%s を付けて実行します\n' "$stg" "$n" "$stg"
