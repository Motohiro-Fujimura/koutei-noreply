import { useCallback, useEffect, useRef, useState } from 'react';

/** 変わった行・カード・棒を強調する時間（設計 5.3：約2秒） */
export const HIGHLIGHT_MS = 2000;

/**
 * 自動反映で変わったものの強調と、読み上げ（`aria-live="polite"`）の文。
 * `mark(ids, count)` で ID の集合を約2秒だけ持ち、「他の利用者の変更を N 件反映しました」を1回だけ出す。
 */
export function useChangeHighlight(): {
  ids: ReadonlySet<string>;
  announcement: string;
  mark: (ids: readonly string[], count: number, text: (n: number) => string) => void;
} {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const mark = useCallback(
    (next: readonly string[], count: number, text: (n: number) => string) => {
      if (count <= 0) return;
      setIds(new Set(next));
      // 同じ文でも読み上げ直されるよう、一度空にしてから入れる
      setAnnouncement('');
      window.setTimeout(() => setAnnouncement(text(count)), 50);
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        setIds(new Set());
        setAnnouncement('');
      }, HIGHLIGHT_MS);
    },
    [],
  );

  return { ids, announcement, mark };
}
