-- 0006_ops_reset_mfa：第二要素の初期化の最終手段（データ編 2.11、ADR-003、SEC-009・SEC-025）
-- 権限だけでなく関数を足す前進のマイグレーション（0001〜0005 は書き換えない）。
--
-- ops_reset_mfa は、「第二要素を登録済みの有効な管理者が、対象以外に1人もいない」ときだけ動く
-- （全管理者が第二要素を失ったときの復旧用。日常の初期化は、他の管理者が画面（POST /users/{id}/mfa-reset）で行う）。
-- 実行できるのは app_ops（IAM データベース認証・承認の経路を通った運用担当者）だけ。
-- 登録コードの HMAC の鍵は Secrets Manager にあり DB は持たないため（0004 の ops_create_first_admin と同じ理由）、
-- 登録コードの乱数と HMAC-SHA256（32 バイト）は呼び出し側の CLI が作って渡す。関数は登録コードを発行も返却もしない。
-- 所有者は app_owner（表の所有者）。関数の本体が固定のため、呼べる範囲はこの処理に限られる。

CREATE FUNCTION ops_reset_mfa(
  p_user_id uuid,
  p_reason text,
  p_enroll_code_hash bytea
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target public.users%ROWTYPE;
  reason_n text := btrim(p_reason);
BEGIN
  -- 書き込みの直列化のキー（共有パッケージの WRITE_LOCK_KEY と同じ値）。
  PERFORM pg_advisory_xact_lock(7345001);

  IF reason_n IS NULL OR char_length(reason_n) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION '理由（1〜500 文字）を指定してください'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_enroll_code_hash IS NULL OR octet_length(p_enroll_code_hash) <> 32 THEN
    RAISE EXCEPTION '登録コードの HMAC-SHA256（32 バイト）を渡してください'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO target FROM public.users WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の利用者がいません' USING ERRCODE = 'no_data_found';
  END IF;
  -- 登録コードは対象が管理者のときだけ発行する（SEC-025）。
  IF target.role <> 'admin' OR NOT target.is_active THEN
    RAISE EXCEPTION '対象は有効な管理者である必要があります'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- 最終手段の条件（SEC-025）：ほかに、第二要素を登録済みの有効な管理者がいれば、その管理者が画面から初期化する。
  IF EXISTS (
    SELECT 1 FROM public.users
    WHERE id <> p_user_id AND role = 'admin' AND is_active AND totp_enrolled_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION '第二要素を登録済みの有効な管理者が他にいるため、この関数は使えません（画面の第二要素の初期化を使ってください）'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.users SET
    totp_secret_enc = NULL,
    totp_enrolled_at = NULL,
    totp_last_step = NULL,
    mfa_enroll_code_hash = p_enroll_code_hash,
    mfa_enroll_code_expires_at = now() + interval '24 hours',
    mfa_enroll_code_issued_by = NULL,
    version = version + 1,
    updated_at = now(),
    updated_by = NULL
  WHERE id = p_user_id;

  -- 対象のセッションをすべて削除（ADR-003）。
  DELETE FROM public.sessions WHERE user_id = p_user_id;

  -- 監査ログ（NFR-012・SEC-009）：実行者・理由。登録コードは記録しない。
  -- security.admin_event は、ほかの管理者への通知の元（SEC-025）。
  INSERT INTO public.audit_logs (action, target_type, target_id, result, detail)
  VALUES
    ('ops.reset_mfa', 'user', p_user_id::text, 'success',
     jsonb_build_object('executedBy', session_user, 'reason', reason_n)),
    ('auth.mfa.enroll_code.issue', 'user', p_user_id::text, 'success',
     jsonb_build_object('source', 'ops_reset_mfa')),
    ('security.admin_event', 'user', p_user_id::text, 'success',
     jsonb_build_object('event', 'mfa_reset', 'source', 'ops_reset_mfa'));
END
$$;

REVOKE ALL ON FUNCTION ops_reset_mfa(uuid, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_reset_mfa(uuid, text, bytea) TO app_ops;
