# 各 entrypoint が読み込む共通の検査（`. "$here/lib.sh"`）。POSIX sh（Alpine の busybox ash でも動く）。
#
# 目的（ADR-010 3. の 3.・SEC-030・SEC-115）：ECS の `command`・環境変数の上書きで、固定のコマンド以外を実行させない。
#   - 引数は、ファミリーごとに許可したものだけ。それ以外は、終了コード 2 で何も実行せずに止まる。
#   - 環境変数は、ファミリーごとに許可した名前だけ。許可していない名前が1つでもあれば、止まる（値は表示しない）。
# このファイルは値を表示しない（秘密が環境変数に入るため。実際に設定されている名前だけを stderr に出す）。
# 秘密は1行で登録すること（値に改行を含めると、検査は拒否する）。

# PATH を固定する（RV6-023）。PATH は上書きできる環境変数のため、そのままだと、検査に使う env・sed を偽物に差し替えられ、
# 検査が素通りになる。以降の外部コマンド（sleep・node など）は、この固定した PATH から探す。
# 検査に使う env・sed は、さらに絶対パスで呼ぶ。glob の展開は無効にする（環境変数の名前・値の展開を避ける）。
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH
set -f

die() {
  printf '%s\n' "entrypoint: $*" >&2
  exit 2
}

# 環境変数の名前を1行ずつ出す。`env` の出力（このシェルが子に渡す環境）を使う。
# （/proc/self/environ は、パイプの末尾のコマンドが読むと、そのコマンド自身の環境になり、検査の対象がずれる。RV6-016）
# 値に改行が含まれると余分な「名前」が見えることがあるが、その場合は拒否に傾く（安全側）。
# 「=」を含まない行（値の続き）は無視する。識別子の形でない名前は、呼び出し側が拒否する（SEC-130 ①）。
# 一覧が取れない（env・sed が動かない）ときは、空の一覧になり、呼び出し側が止める（RV6-023）。
list_env_names() {
  /usr/bin/env | /bin/sed -n 's/^\([^=]*\)=.*/\1/p'
}

# どのファミリーでも許す名前：シェル・コンテナの基盤が入れるもの、ECS が入れるもの、RDS の CA の置き場所。
# AWS_ は ECS の資格情報・リージョンに使う名前だけ（AWS_ENDPOINT_URL・AWS_CA_BUNDLE・AWS_PROFILE などは許さない）。
base_env_allowed() {
  case "$1" in
    PATH | HOME | HOSTNAME | PWD | OLDPWD | SHLVL | _ | TERM | LANG | TZ) return 0 ;;
    NODE_VERSION | YARN_VERSION | NODE_EXTRA_CA_CERTS) return 0 ;;
    AWS_REGION | AWS_DEFAULT_REGION | AWS_EXECUTION_ENV) return 0 ;;
    AWS_CONTAINER_CREDENTIALS_RELATIVE_URI | AWS_CONTAINER_AUTHORIZATION_TOKEN*) return 0 ;;
    ECS_CONTAINER_METADATA_URI | ECS_CONTAINER_METADATA_URI_V4 | ECS_AGENT_URI) return 0 ;;
  esac
  return 1
}

# 使い方：require_env_names "NODE_ENV DATABASE_URL …"（そのファミリーに許す名前を空白区切りで）
require_env_names() {
  allowed=" $1 "
  names=$(list_env_names)
  # 一覧が取れていることの確認：NODE_ENV はすべてのファミリーが必ず持つ（イメージの ENV）。なければ検査できていないので止める
  case "
$names
" in
    *"
NODE_ENV
"*) ;;
    *) die "環境変数の一覧を取得できないか、NODE_ENV がありません（検査できないため止めます）" ;;
  esac
  # 名前は1行に1つ。空白を含む名前を分割して誤って通さないよう、改行だけで区切る
  old_ifs=$IFS
  IFS='
'
  for name in $names; do
    case "$name" in
      "" | [0-9]* | *[!A-Za-z0-9_]*)
        IFS=$old_ifs
        die "識別子の形でない名前の環境変数があります（拒否します）"
        ;;
    esac
    if base_env_allowed "$name"; then
      continue
    fi
    case "$allowed" in
      *" $name "*) continue ;;
    esac
    IFS=$old_ifs
    # 値に改行を含む環境変数の続きの行は「名前」に見えるが、実際には設定されていない。その名前は表示しない（RV6-026）
    if eval "[ \"\${$name+set}\" = set ]"; then
      die "許可していない環境変数があります：$name"
    fi
    die "環境変数の値に改行が含まれているようです（秘密は1行で登録してください。拒否します）"
  done
  IFS=$old_ifs
}

# 値が空でないこと（必須の環境変数）。値は表示しない。
require_nonempty() {
  for name in "$@"; do
    eval "value=\${$name-}"
    [ -n "$value" ] || die "必須の環境変数が空です：$name"
  done
}

# 引数がないこと。使い方：no_args "$#"
no_args() {
  [ "$1" -eq 0 ] || die "このコンテナは引数を受け付けません（command を上書きしないでください）"
}

# 値が postgres(ql):// で始まる接続文字列であること。
require_postgres_url() {
  eval "value=\${$1-}"
  case "$value" in
    postgres://* | postgresql://*) ;;
    *) die "$1 は postgresql:// で始まる接続文字列である必要があります" ;;
  esac
}

# 接続文字列に、そのパラメータが「ちょうど1回、求める値で」含まれていること（RDS の証明書を検証する指定を、人が登録する値に
# 求める。重複した指定で後の値が勝つのを防ぐ。RV6-020・SEC-134）。
# 使い方：require_url_param 変数名 "sslmode=verify-full"
require_url_param() {
  eval "value=\${$1-}"
  want=$2
  key=${want%%=*}
  count=0
  rest=$value
  while :; do
    case "$rest" in
      *"?$key="*) rest=${rest#*"?$key="} ;;
      *"&$key="*) rest=${rest#*"&$key="} ;;
      *) break ;;
    esac
    count=$((count + 1))
  done
  [ "$count" -eq 1 ] || die "$1 の $key は、ちょうど1回の指定が必要です"
  case "$value" in
    *"?$want" | *"?$want&"* | *"&$want" | *"&$want&"*) ;;
    *) die "$1 に $want が必要です" ;;
  esac
}
