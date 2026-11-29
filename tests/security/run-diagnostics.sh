#!/bin/sh
# 診断の起動コマンドを表示する（実行はしない）。宛先は環境変数 STG_FQDN と PERF_DENY_HOSTS。
# 使い方（リポジトリの最上位で）：
#   set -a; . tests/perf/stg-target.env; set +a; sh tests/security/run-diagnostics.sh [zap|testssl]
set -eu
set -f
root=$(cd "$(dirname "$0")/../.." && pwd)
sh "$root/tests/perf/preflight.sh"

# preflight と同じ正規化（前後の空白除去・小文字・末尾の . を 1 つ除去）と許可の一覧。表示する値は検証済みのものだけ
ws=$(printf ' \t\r')
stg=$(printf '%s' "${STG_FQDN:-}" | tr 'A-Z' 'a-z' | sed "s/^[$ws]*//; s/[$ws]*\$//" | sed 's/\.$//')
# Linux では、出力先 .diag-out を自分の権限で作れるよう、コンテナの利用者を合わせる（表示する起動コマンドに付く）
if [ "$(uname -s)" = Linux ]; then uopt='-u "$(id -u):$(id -g)" '; else uopt=''; fi
printf '%s' "$stg" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' || { printf 'NG: STG_FQDN が不正です\n' >&2; exit 1; }

tool="${1:-}"
case "$tool" in
  testssl)
    printf '次を、リポジトリの最上位で、発注者の診断の許可（性能・診断の準備.md 2.4）を得てから実行します：\n'
    printf '  mkdir -p .diag-out && docker run --rm -t %s-v "$PWD/.diag-out:/out" drwetter/testssl.sh@sha256:<ダイジェスト> $(cat tests/security/testssl-stg.args) --jsonfile /out/testssl-stg.json %s:443\n' "$uopt" "$stg"
    ;;
  zap)
    printf '次を、リポジトリの最上位で、発注者の診断の許可を得てから実行します（STG_URL を渡す）：\n'
    printf '  mkdir -p .diag-out && docker run --rm -t %s-e STG_URL=https://%s -v "$PWD/tests/security:/zap/wrk:ro" -v "$PWD/.diag-out:/zap/out" ghcr.io/zaproxy/zaproxy@sha256:<ダイジェスト> zap.sh -cmd -autorun /zap/wrk/zap-stg.yaml\n' "$uopt" "$stg"
    printf '※ 予備診断（受動のみ）で ZAP の履歴を開き、宛先以外への要求が 0 件であることを確かめて記録してから、能動の診断に進む。\n'
    ;;
  *)
    printf '使い方：sh tests/security/run-diagnostics.sh zap|testssl\n' >&2
    exit 2
    ;;
esac
printf '※ 診断の出力 .diag-out/ は .gitignore 済み。コミットしない。診断が終わったら消す（後片付け：stgのE2E用アカウント手順書.md 5 章）。\n'
printf '※ イメージはダイジェスト（@sha256:）で固定する（README の「イメージの固定」）。\n'
