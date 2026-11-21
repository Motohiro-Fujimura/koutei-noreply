#!/bin/sh
# app（ECS のサービス）の起動。引数なし。環境変数は CDK が設定するものだけ（lib.sh）。
# 自分の場所は、外部コマンドを使わずに求める（PATH を固定する前に dirname などを呼ばない。RV6-023）
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
here=$(CDPATH= cd -- "$here" && pwd) || exit 2
. "$here/lib.sh"

no_args "$#"
require_env_names "NODE_ENV PORT HOST LOG_LEVEL TRUST_PROXY_HOPS BUILD_ID AUDIT_LOG_IP MAINTENANCE_MODE \
PWNED_PASSWORDS_ENABLED PWNED_PASSWORDS_URL TOTP_ENCRYPTION_KEY_ID WEB_DIST_DIR \
DATABASE_URL LOGIN_KEY_HMAC_KEY ENROLL_CODE_HMAC_KEY TOTP_ENCRYPTION_KEYS \
CSP_REPORT_ONLY DB_POOL_MAX ALLOWED_ORIGINS COMMON_PASSWORDS_FILE"
require_nonempty BUILD_ID WEB_DIST_DIR DATABASE_URL
require_url_param DATABASE_URL "sslmode=verify-full" # RDS の証明書を検証する（RV6-020 b）

# 画面に埋め込んだビルド ID（イメージのビルド時に /app/build-id へ書く）と、タスク定義の BUILD_ID が同じであること（RV6-018）
[ -r "$here/../build-id" ] || die "イメージにビルド ID のファイルがありません"
image_build_id=$(cat "$here/../build-id")
[ "$image_build_id" = "$BUILD_ID" ] || die "BUILD_ID がイメージのビルド ID と違います（イメージと設定の取り違え）"

exec node "$here/../dist/server.js"
