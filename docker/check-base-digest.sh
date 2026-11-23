#!/bin/sh
# 基底イメージのダイジェストと版が古くなっていないかの確認（RV7-026・SEC-149・151・152・153・154。毎週の CI と手元の両方で流す）。
#   sh docker/check-base-digest.sh
# Dockerfile の ARG NODE_IMAGE（タグ＋ダイジェスト）を読み、次の2つを確かめる。読むだけで、何も取得・変更しない。
#   (1) 同じタグの今の index のダイジェストと同じか。linux/amd64・linux/arm64 の両方を含む index（manifest list）であること。
#   (2) 変種を固定しないタグ（node:24-alpine）の今の Node の版（config の NODE_VERSION。linux/amd64）と、固定したイメージの
#       Node の版が同じか。固定したタグ（24-alpine3.<版>。例：24-alpine3.24）は、Alpine の新しい版が出ると更新されなくなる。それに気づくため（SEC-151）。
# 終了コード：0 ＝ 一致、1 ＝ 古い（ダイジェスト・Node の版のどちらかが違う。上げる手順は docs/09_release/環境構成.md 3章）、
#            2 ＝ 読めない・形が違う・確認できない（ネットワーク・docker の問題。確認できないときだけ、間を置いて再試行する）。
# 結果（一致・古い・確認できない）は、GITHUB_STEP_SUMMARY があればそこにも書く（なくても動く。SEC-152）。
# 環境変数：CHECK_ATTEMPTS（既定 3）、CHECK_RETRY_SLEEP（既定 20 秒）。
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
attempts="${CHECK_ATTEMPTS:-3}"
retry_sleep="${CHECK_RETRY_SLEEP:-20}"
# 正の整数だけ。上限：回数 10、間隔 300 秒（RV7-033・SEC-156）
case "$attempts" in '' | *[!0-9]* | 0 | 0[0-9]*) echo "CHECK_ATTEMPTS は正の整数（1〜10）：'$attempts'" >&2; exit 2 ;; esac
case "$retry_sleep" in '' | *[!0-9]* | ?????*) echo "CHECK_RETRY_SLEEP は 0〜300 の整数：'$retry_sleep'" >&2; exit 2 ;; esac
if [ "$attempts" -gt 10 ] || [ "$retry_sleep" -gt 300 ]; then echo "CHECK_ATTEMPTS は10以下、CHECK_RETRY_SLEEP は300以下" >&2; exit 2; fi

summary() { # 使い方：summary <見出し> <本文>
  # 外部の出力（docker の失敗の文）が入りうるため、改行を空白にし、:: （ワークフローのコマンド）を無害にする（SEC-157）
  body="$(printf '%s' "$2" | tr '\n\r' '  ' | sed 's/::/: :/g')"
  echo "$1：$body"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '### 基底イメージの確認：%s\n\n%s\n\n' "$1" "$body" >>"$GITHUB_STEP_SUMMARY" 2>/dev/null || true
  fi
}

# --- Dockerfile の読み取りと形の検査（ここで失敗するものは再試行しても直らない。SEC-153） ---
lines="$(grep -c '^ARG NODE_IMAGE=' "$root/Dockerfile")"
if [ "$lines" != "1" ]; then
  summary "確認できない" "Dockerfile の ARG NODE_IMAGE= の行が ${lines} 個（ちょうど1個が必要）"
  exit 2
fi
ref="$(sed -n 's/^ARG NODE_IMAGE=//p' "$root/Dockerfile")"
# 形の検査（ci.yml のリリースのビルドと同じ。タグは [A-Za-z0-9._-]+、ダイジェストは16進64文字。SEC-150・153）
if ! printf '%s\n' "$ref" | grep -Eq '^node:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$'; then
  summary "確認できない" "Dockerfile の ARG NODE_IMAGE が、タグ＋ダイジェストの形でない：'${ref}'"
  exit 2
fi
tag="${ref%%@*}"
pinned="${ref##*@}"
# 変種を固定しないタグ：node:24-alpine3.24 → node:24-alpine
floating="$(printf '%s\n' "$tag" | sed -En 's/^(node:[0-9]+(\.[0-9]+)*-alpine)[0-9.]+$/\1/p')"
if [ -z "$floating" ]; then
  summary "確認できない" "タグ ${tag} から、変種を固定しないタグ（node:<版>-alpine）を作れない。check-base-digest.sh を見直す"
  exit 2
fi

# linux/amd64 の config の NODE_VERSION（--format '{{json .Image}}' はプラットフォームごとの対応表を返す）
node_version() { # 使い方：node_version <参照>
  docker buildx imagetools inspect --format '{{json .Image}}' "$1" 2>/dev/null | awk '
    /^  "[a-z0-9\/]+": \{/ { p = $1; gsub(/[" :{]/, "", p); next }
    p == "linux/amd64" && /"NODE_VERSION=/ { v = $0; sub(/.*NODE_VERSION=/, "", v); sub(/".*/, "", v); print v; exit }'
}

# 1回の確認。0＝一致、1＝古い、2＝確認できない。結果の文は $msg に入れる
check_once() {
  out="$(docker buildx imagetools inspect "$tag" 2>&1)" || { msg="docker buildx imagetools inspect ${tag} に失敗：${out}"; return 2; }
  current="$(printf '%s\n' "$out" | sed -n 's/^Digest:[[:space:]]*//p' | head -n 1)"
  if ! printf '%s\n' "$current" | grep -Eq '^sha256:[0-9a-f]{64}$'; then msg="今のダイジェストを読めない：'${current}'"; return 2; fi
  # OCI の index と Docker の manifest list のどちらも index として受け付ける（SEC-154）
  if ! printf '%s\n' "$out" | grep -Eq 'MediaType:[[:space:]]+application/vnd\.(oci\.image\.index\.v1|docker\.distribution\.manifest\.list\.v2)\+json'; then
    msg="${tag} は image index（manifest list）ではない"; return 2
  fi
  for plat in linux/amd64 linux/arm64; do
    printf '%s\n' "$out" | grep -Eq "^[[:space:]]*Platform:[[:space:]]+${plat}(/|[[:space:]]|\$)" \
      || { msg="${tag} の index に ${plat} がない"; return 2; }
  done
  pinned_ver="$(node_version "$ref")"
  float_ver="$(node_version "$floating")"
  # 版は数字3つの形だけ受け付ける（SEC-157）
  printf '%s\n' "$pinned_ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || pinned_ver=""
  printf '%s\n' "$float_ver" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || float_ver=""
  status=0
  msg="Dockerfile のダイジェスト ${pinned}（Node ${pinned_ver:-不明}）、今の ${tag} は ${current}、今の ${floating} の Node は ${float_ver:-不明}。"
  if [ "$pinned" != "$current" ]; then
    # ダイジェストの違いは、それだけで結果（版を読めなくても古いと言える）
    msg="${msg} ダイジェストが違う：Dockerfile の ARG NODE_IMAGE の @sha256: 以降を ${current} に上げる。"; status=1
  fi
  if [ -z "$pinned_ver" ] || [ -z "$float_ver" ]; then
    [ "$status" = "1" ] || { msg="Node の版を読めない。${msg}"; return 2; }
  elif [ "$pinned_ver" != "$float_ver" ]; then
    msg="${msg} Node の版が違う：固定したタグ ${tag} が更新されていない可能性がある。タグ（Alpine の版）を見直す。"; status=1
  fi
  return "$status"
}

n=1
while :; do
  check_once; rc=$?
  # 確認できないときだけ再試行する（古い・一致は結果なので再試行しない。SEC-152 ③）
  if [ "$rc" -ne 2 ] || [ "$n" -ge "$attempts" ]; then break; fi
  echo "確認できない（${n}/${attempts} 回目）：${msg}。${retry_sleep} 秒後に再試行する" >&2
  sleep "$retry_sleep"
  n=$((n + 1))
done
case "$rc" in
  0) summary "一致" "${msg} 古くなっていない。" ;;
  1) summary "古い" "${msg} 手順：docs/09_release/環境構成.md 3章。" >&2 ;;
  *) summary "確認できない" "${msg}（${n} 回試した）" >&2 ;;
esac
exit "$rc"
