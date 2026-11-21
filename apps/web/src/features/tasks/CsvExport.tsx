import { Button, Group, Text } from '@mantine/core';
import { useEffect, useId, useRef, useState } from 'react';
import { isApiError } from '../../api/problem';
import { describeApiError } from '../../lib/apiMessage';
import { messages } from '../../messages';
import { downloadTasksCsv } from './exportCsv';
import type { TaskFilters } from './filters';

const m = messages.csvImport.export;

/**
 * SCR-06 の［CSV 出力］と注記（設計 7.6.6・DES-017）。
 * - 名札に対象件数を含める（「CSV 出力（35 件）」）。0件のときは無効にして「出力するタスクがありません」を添える。
 * - 作成中は「CSV を作成しています…」、失敗は「CSV を作成できませんでした。…」。権限は全員（API 4.9）。
 * - 注記は CSV インジェクション対策の先頭の「'」の説明（SEC-008 関連）。
 */
export function CsvExport({
  filters,
  total,
  disabled = false,
}: {
  filters: TaskFilters;
  /** 条件に合う件数（一覧の total）。読み込み中・読み込みに失敗したときは null（0件とは区別する。RV5-010） */
  total: number | null;
  /** 条件が不正などで出力できないとき */
  disabled?: boolean;
}) {
  const noteId = useId();
  const [making, setMaking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  // 画面を離れたら待ち受けをやめる
  useEffect(() => () => controller.current?.abort(), []);

  const run = async () => {
    const ctl = new AbortController();
    controller.current = ctl;
    setMaking(true);
    setFailed(null);
    setSaved(null);
    try {
      setSaved(await downloadTasksCsv(filters, ctl.signal));
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      // 通信の失敗・5xx・400 など、どれも設計の文言に統一する。保守中は共通の文言のほうが案内になる。
      // 回数制限（429）は、同時の出力・1分あたりの回数のどちらも、待ってから押し直す案内（SEC-098）
      setFailed(
        isApiError(e) && e.status === 429
          ? m.rateLimited
          : isApiError(e) && e.status === 503
            ? describeApiError(e).message
            : m.failed,
      );
    } finally {
      setMaking(false);
    }
  };

  const known = total !== null;
  const empty = total === 0;
  return (
    <div className="csv-export">
      <Group gap="sm" align="center">
        <Button
          variant="default"
          size="compact-md"
          disabled={disabled || empty || making}
          loading={making}
          loaderProps={{ size: 'xs' }}
          aria-label={known ? m.buttonLabel(total) : m.buttonLabelUnknown}
          aria-describedby={noteId}
          onClick={() => void run()}
        >
          {known ? m.button(total) : m.buttonUnknown}
        </Button>
        {empty ? <Text size="sm">{m.empty}</Text> : null}
        {making ? (
          <Text size="sm" role="status">
            {m.making}
          </Text>
        ) : null}
        {saved ? (
          <Text size="sm" role="status">
            {m.done(saved)}
          </Text>
        ) : null}
        {failed ? (
          <Text size="sm" role="alert" c="red.8">
            {failed}
          </Text>
        ) : null}
      </Group>
      <Text id={noteId} size="xs" c="dimmed" mt={4}>
        {m.note}
      </Text>
    </div>
  );
}
