-- 0008_ops_redact_replace：運用の関数 2 本（インクリメント7）。前進のマイグレーション（0001〜0007 は書き換えない）。
--   1. ops_redact_history_value：変更履歴の値の伏せ字（SEC-093 ②、データ編 2.10）
--   2. ops_replace_name_in_memos：匿名化の後の、メモの中の「移行元の担当者」の名前の置換（B-101、データ編 2.4・2.11）
-- どちらも SECURITY DEFINER（所有者 app_owner）、search_path 固定、表名は public. で修飾、EXECUTE は app_ops だけ。
-- app_user・app_bootstrap・app_purge・app_backup には与えない。change_histories・tasks の更新の権限は、
-- 関数の本体が固定のため、app_ops 自身には表の UPDATE を与えないまま（SEC-009）。

-- ---------------------------------------------------------------------------
-- 1. ops_redact_history_value(p_history_id, p_reason)
--    履歴の行 ID と理由だけを受け取る。伏せたい文字列は引数に渡さない（DB の監査のログ・監査ログに秘密を残さないため）。
--    指定した行の old_value・new_value（NULL でない側）を「（管理者が伏せ字にしました）」にする。
--    change_histories には変更番号がなく、画面への通知（/sync）の対象でもない（SEC-093 ② (c)）。
--    同じ文が前後の行にもあれば、運用担当者が行 ID ごとに実行する。
-- ---------------------------------------------------------------------------
CREATE FUNCTION ops_redact_history_value(
  p_history_id bigint,
  p_reason text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  h public.change_histories%ROWTYPE;
  reason_n text := btrim(p_reason);
  redacted constant text := '（管理者が伏せ字にしました）';
BEGIN
  IF reason_n IS NULL OR char_length(reason_n) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION '理由（1〜500 文字）を指定してください'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO h FROM public.change_histories WHERE id = p_history_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '対象の変更履歴がありません' USING ERRCODE = 'no_data_found';
  END IF;

  UPDATE public.change_histories SET
    old_value = CASE WHEN old_value IS NULL THEN NULL ELSE redacted END,
    new_value = CASE WHEN new_value IS NULL THEN NULL ELSE redacted END
  WHERE id = p_history_id;

  -- 元の値は記録しない。
  INSERT INTO public.audit_logs (action, target_type, target_id, result, detail)
  VALUES ('ops.redact_history', h.entity_type::text, h.entity_id::text, 'success',
    jsonb_build_object(
      'executedBy', session_user,
      'reason', reason_n,
      'historyId', h.id,
      'entityId', h.entity_id,
      'fieldName', h.field_name));
END
$$;

REVOKE ALL ON FUNCTION ops_redact_history_value(bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops_redact_history_value(bigint, text) TO app_ops;

-- ---------------------------------------------------------------------------
-- 2. ops_replace_name_in_memos(p_user_id, p_old_names, p_reason, p_dry_run)
--    メモの各行のうち「移行元の予定担当者：」「移行元の実担当者：」で始まる行の、名前の部分だけを置き換える。
--    （共有パッケージの ORIGIN_ASSIGNEE_MEMO_PREFIX と同じ文字列。）
-- ---------------------------------------------------------------------------

-- 内部の補助関数。値を行に分けて、接頭辞の行の名前が p_norm_names（正規化済み）に一致すれば p_replacement にする。
-- SECURITY INVOKER（呼び出し元の関数の権限で動く）。EXECUTE は所有者だけ（呼び出し元の SECURITY DEFINER 関数の所有者）。
CREATE FUNCTION ops_replace_origin_names(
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
         AND normalize(btrim(substr(lines[i], char_length(pfx) + 1)), NFKC) = ANY (p_norm_names) THEN
        lines[i] := pfx || p_replacement;
        EXIT;
      END IF;
    END LOOP;
  END LOOP;
  RETURN array_to_string(lines, E'\n');
END
$$;
REVOKE ALL ON FUNCTION ops_replace_origin_names(text, text[], text) FROM PUBLIC;

CREATE FUNCTION ops_replace_name_in_memos(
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
    IF n IS NULL OR char_length(btrim(n)) NOT BETWEEN 1 AND 100 THEN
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

  SELECT array_agg(normalize(btrim(x), NFKC)) INTO norm_names FROM unnest(p_old_names) AS x;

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
