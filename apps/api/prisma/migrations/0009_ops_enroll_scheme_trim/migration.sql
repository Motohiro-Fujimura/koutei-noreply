-- 0009_ops_enroll_scheme_trim：インクリメント6・7 の差し戻し 1 回目の対応。前進のマイグレーション（0001〜0008 は書き換えない）。
--   1. SEC-107：登録コードの保存値に、鍵を使わない SHA-256 方式（33 バイト：先頭 0x01 + SHA-256）を加える。
--      ops の CLI（reset-mfa・bootstrap-admin）に HMAC の鍵を渡さずに済ませるため。列は増やさず、値の形（長さと先頭の印）で区別する。
--      既存の HMAC 方式（32 バイト）もそのまま受け付ける。アプリは保存値の形を見て照合する（auth/enroll-code.ts）。
--   2. RV7-002：ops_replace_origin_names・ops_replace_name_in_memos の空白の除き方を 0004 と同じ順
--      btrim(normalize(x, NFKC), E' \t\r') にそろえる。全角空白（NFKC で半角になる）と、CRLF の CR が残って、
--      末尾が全角空白の行が置換から漏れる問題の修正。0008 は開発・試験 DB に適用済みのため書き換えず、ここで CREATE OR REPLACE する。
-- CREATE OR REPLACE は所有者・EXECUTE の権限を保つ。念のため REVOKE・GRANT も同じ内容を再実行する（べき等）。

-- ---------------------------------------------------------------------------
-- 1. 登録コードの保存値の形（SEC-107）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ops_reset_mfa(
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
  IF p_enroll_code_hash IS NULL OR NOT (
    octet_length(p_enroll_code_hash) = 32
    OR (octet_length(p_enroll_code_hash) = 33 AND get_byte(p_enroll_code_hash, 0) = 1)
  ) THEN
    RAISE EXCEPTION '登録コードの保存値の形が違います（HMAC-SHA256 の 32 バイト、または印 0x01 つきの SHA-256 の 33 バイト）'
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

CREATE OR REPLACE FUNCTION ops_create_first_admin(
  p_login_id text,
  p_display_name text,
  p_password_hash text,
  p_enroll_code_hash bytea
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  new_id uuid;
  name_n text := btrim(normalize(p_display_name, NFKC));
BEGIN
  -- 書き込みの直列化のキー（共有パッケージの WRITE_LOCK_KEY と同じ値）。
  PERFORM pg_advisory_xact_lock(7345001);

  IF EXISTS (SELECT 1 FROM public.users WHERE role = 'admin' AND is_active) THEN
    RAISE EXCEPTION '有効な管理者がすでにいるため、最初の管理者は作成できません'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 表示名の規則（DES-050 (9)）：NFKC・前後の空白を除いて 1〜50 文字、予約の接頭辞は不可。
  IF name_n IS NULL OR char_length(name_n) NOT BETWEEN 1 AND 50 OR name_n LIKE '匿名化済み-%' THEN
    RAISE EXCEPTION '表示名が規則（1〜50 文字、匿名化済み- で始まらない）に合いません';
  END IF;
  IF p_password_hash IS NULL OR p_password_hash NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'パスワードのハッシュは Argon2id の形式で渡してください';
  END IF;
  IF p_enroll_code_hash IS NULL OR NOT (
    octet_length(p_enroll_code_hash) = 32
    OR (octet_length(p_enroll_code_hash) = 33 AND get_byte(p_enroll_code_hash, 0) = 1)
  ) THEN
    RAISE EXCEPTION '登録コードの保存値の形が違います（HMAC-SHA256 の 32 バイト、または印 0x01 つきの SHA-256 の 33 バイト）';
  END IF;

  INSERT INTO public.users (
    login_id, display_name, role, password_hash, must_change_password,
    initial_password_expires_at, mfa_enroll_code_hash, mfa_enroll_code_expires_at
  ) VALUES (
    lower(p_login_id), name_n, 'admin', p_password_hash, true,
    now() + interval '72 hours', p_enroll_code_hash, now() + interval '24 hours'
  ) RETURNING id INTO new_id;

  -- 監査ログ（NFR-012）。秘密の値は記録しない。
  INSERT INTO public.audit_logs (action, target_type, target_id, result, detail)
  VALUES
    ('user.bootstrap', 'user', new_id::text, 'success', '{}'::jsonb),
    ('ops.create_first_admin', 'user', new_id::text, 'success',
     jsonb_build_object('executedBy', session_user));
  RETURN new_id;
END
$$;

REVOKE ALL ON FUNCTION ops_create_first_admin(text, text, text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_create_first_admin(text, text, text, bytea) TO app_bootstrap;

-- ---------------------------------------------------------------------------
-- 2. 名前の置換の空白の扱い（RV7-002）
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ops_replace_origin_names(
  p_text text,
  p_norm_names text[],
  p_replacement text
) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  prefixes constant text[] := ARRAY['移行元の予定担当者：', '移行元の実担当者：'];
  lines text[];
  i integer;
  pfx text;
BEGIN
  IF p_text IS NULL THEN
    RETURN NULL;
  END IF;
  lines := string_to_array(p_text, E'\n');
  FOR i IN 1 .. cardinality(lines) LOOP
    FOREACH pfx IN ARRAY prefixes LOOP
      IF left(lines[i], char_length(pfx)) = pfx
         AND btrim(normalize(substr(lines[i], char_length(pfx) + 1), NFKC), E' \t\r') = ANY (p_norm_names) THEN
        lines[i] := pfx || p_replacement;
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
  RETURN array_to_string(lines, E'\n');
END
$$;
REVOKE ALL ON FUNCTION ops_replace_origin_names(text, text[], text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION ops_replace_name_in_memos(
  p_user_id uuid,
  p_old_names text[],
  p_reason text,
  p_dry_run boolean DEFAULT true
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  target public.users%ROWTYPE;
  reason_n text := btrim(p_reason);
  norm_names text[];
  n text;
  task_rows integer;
  history_rows integer;
BEGIN
  IF reason_n IS NULL OR char_length(reason_n) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION '理由（1〜500 文字）を指定してください'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_old_names IS NULL OR cardinality(p_old_names) NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION '元の名前は 1〜20 件で指定してください'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  FOREACH n IN ARRAY p_old_names LOOP
    IF n IS NULL OR char_length(btrim(normalize(n, NFKC), E' \t\r')) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION '元の名前は NULL を含まず、各 1〜100 文字で指定してください'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END LOOP;
  p_dry_run := COALESCE(p_dry_run, true);

  SELECT * INTO target FROM public.users WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の利用者がいません' USING ERRCODE = 'no_data_found';
  END IF;
  -- 匿名化の後に行う作業（置き換え後の名前は匿名化済みの表示名。データ編 2.4）。
  IF target.anonymized_at IS NULL THEN
    RAISE EXCEPTION '対象の利用者は匿名化されていません' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT array_agg(btrim(normalize(x, NFKC), E' \t\r')) INTO norm_names FROM unnest(p_old_names) AS x;

  IF p_dry_run THEN
    -- 確認の実行：件数を返すだけ（何も変えず、監査ログも書かない）。
    SELECT count(*) INTO task_rows FROM public.tasks
      WHERE memo LIKE '%移行元の%担当者：%'
        AND public.ops_replace_origin_names(memo, norm_names, target.display_name) IS DISTINCT FROM memo;
    SELECT count(*) INTO history_rows FROM public.change_histories
      WHERE field_name = 'memo'
        AND (old_value LIKE '%移行元の%担当者：%' OR new_value LIKE '%移行元の%担当者：%')
        AND (public.ops_replace_origin_names(old_value, norm_names, target.display_name) IS DISTINCT FROM old_value
          OR public.ops_replace_origin_names(new_value, norm_names, target.display_name) IS DISTINCT FROM new_value);
    RETURN task_rows + history_rows;
  END IF;

  -- 書き込みの直列化のキー（共有パッケージの WRITE_LOCK_KEY と同じ値）。tasks の更新は画面の書き込みと同じ順に並べる。
  PERFORM pg_advisory_xact_lock(7345001);

  -- tasks.updated_by は NOT NULL のため、更新者は変えない（設計の「NULL」は表の制約と合わない。実装メモ B-120）。
  -- 変更番号はトリガーで進み、画面に変更が届く。version を進めるので、編集中の利用者は競合として知る。
  UPDATE public.tasks SET
    memo = public.ops_replace_origin_names(memo, norm_names, target.display_name),
    version = version + 1,
    updated_at = now()
  WHERE memo LIKE '%移行元の%担当者：%'
    AND public.ops_replace_origin_names(memo, norm_names, target.display_name) IS DISTINCT FROM memo;
  GET DIAGNOSTICS task_rows = ROW_COUNT;

  -- 履歴の行は追加しない（追加すると「変更前」に元の名前が残るため）。
  UPDATE public.change_histories SET
    old_value = public.ops_replace_origin_names(old_value, norm_names, target.display_name),
    new_value = public.ops_replace_origin_names(new_value, norm_names, target.display_name)
  WHERE field_name = 'memo'
    AND (old_value LIKE '%移行元の%担当者：%' OR new_value LIKE '%移行元の%担当者：%')
    AND (public.ops_replace_origin_names(old_value, norm_names, target.display_name) IS DISTINCT FROM old_value
      OR public.ops_replace_origin_names(new_value, norm_names, target.display_name) IS DISTINCT FROM new_value);
  GET DIAGNOSTICS history_rows = ROW_COUNT;

  -- 元の名前・置き換えた文は記録しない。
  INSERT INTO public.audit_logs (action, target_type, target_id, result, detail)
  VALUES ('ops.replace_name', 'user', p_user_id::text, 'success',
    jsonb_build_object(
      'executedBy', session_user,
      'reason', reason_n,
      'nameCount', cardinality(p_old_names),
      'taskRows', task_rows,
      'historyRows', history_rows));
  RETURN task_rows + history_rows;
END
$$;

REVOKE ALL ON FUNCTION ops_replace_name_in_memos(uuid, text[], text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_replace_name_in_memos(uuid, text[], text, boolean) TO app_ops;
