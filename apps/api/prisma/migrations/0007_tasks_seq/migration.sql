-- 0007_tasks_seq：タスクの登録順の列 tasks.seq（RV4-005）。前進のマイグレーション（0001〜0006 は書き換えない）。
-- 「登録順（Excel の No.）」は created_at だけでは決まらない（CSV 取り込みなど、1回の書き込みトランザクションで
-- 作った行は created_at が同じになり、並びが ID の乱数で決まるため）。そこで、挿入のたびに増える連番 seq を持たせ、
-- 一覧の「No.」・ガントの同順位・CSV の並びは seq の昇順に統一する。
-- 既存の行は (created_at, id) の順で 1 から振る。振り直しの UPDATE は、変更番号のトリガーを止めて行う
-- （全タスクの change_no が進むと、全利用者の /sync が overflow になるため）。

ALTER TABLE "tasks" ADD COLUMN "seq" bigint;

ALTER TABLE "tasks" DISABLE TRIGGER "trg_tasks_change_no";
UPDATE "tasks" t SET "seq" = o.n
  FROM (SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS n FROM "tasks") o
 WHERE t."id" = o."id";
ALTER TABLE "tasks" ENABLE TRIGGER "trg_tasks_change_no";

ALTER TABLE "tasks" ALTER COLUMN "seq" SET NOT NULL;
ALTER TABLE "tasks" ALTER COLUMN "seq" ADD GENERATED ALWAYS AS IDENTITY;

-- 続きの番号を、既存の最大値の次から（空の表なら 1 から）。
DO $$
DECLARE
  next_seq bigint;
BEGIN
  SELECT COALESCE(max("seq"), 0) + 1 INTO next_seq FROM public."tasks";
  EXECUTE format('ALTER TABLE public."tasks" ALTER COLUMN "seq" RESTART WITH %s', next_seq);
END
$$;

CREATE UNIQUE INDEX "uq_tasks_seq" ON "tasks"("seq");
