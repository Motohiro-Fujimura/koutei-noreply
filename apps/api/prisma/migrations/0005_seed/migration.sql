-- 0005_seed：初期データ（本番・stg・dev 共通。詳細設計_データ 2.5）
-- 状態・区分・期限間近日数は管理者が画面から変える（NFR-014）。マイグレーションは再実行されないため、
-- 変更は上書きされない。利用者（ユーザー）の初期データは入れない（最初の管理者は ops_create_first_admin）。
-- 値は共有パッケージの INITIAL_STATUSES・INITIAL_CATEGORIES と同じ（テストで一致を確認する）。

INSERT INTO "statuses" ("name", "sort_order", "is_done") VALUES
  ('未対応', 1, false),
  ('対応中', 2, false),
  ('対応済み', 3, false),
  ('確認済み', 4, false),
  ('完了', 5, true);

INSERT INTO "categories" ("name", "sort_order") VALUES
  ('新規開発', 1),
  ('保守運用', 2),
  ('改善提案', 3);

INSERT INTO "settings" ("key", "value") VALUES
  ('due_soon_days', '3'::jsonb);
