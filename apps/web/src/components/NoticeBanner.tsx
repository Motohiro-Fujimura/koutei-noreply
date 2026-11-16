import { Button } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { apiFetch } from '../api/client';
import { useIsPhone } from '../hooks/useIsPhone';
import { formatMaintenanceRange } from '../lib/noticeTime';
import { messages } from '../messages';
import type { ActiveNotice } from '../shared';

export const ACTIVE_NOTICES_KEY = ['notices', 'active'] as const;
const MAX_SHOWN = 2;
/** 表示期間の開始（/sync で伝わらない）を拾うための、定期の取り直し（実装メモ B-83・W4-4） */
const SAFETY_REFRESH_MS = 60_000;

/**
 * 表示期間の終了を過ぎたお知らせを、取り直しを待たずに消すための時計。次の終了の時刻に1回だけ進める。
 * （setTimeout の上限を超える先の時刻は、上限で切って、また次に判定する）
 */
function useNextExpiryClock(items: readonly Pick<ActiveNotice, 'displayUntil'>[]): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const current = Date.now();
    const next = items
      .map((n) => new Date(n.displayUntil).getTime())
      .filter((t) => t > current)
      .sort((a, b) => a - b)[0];
    if (next === undefined) return undefined;
    const id = window.setTimeout(
      () => setNow(Date.now()),
      Math.min(next - current + 50, 2 ** 31 - 1),
    );
    return () => window.clearTimeout(id);
  }, [items, now]);
  return now;
}

/** 本文（停止予定があれば先頭に「11/20（金）22:00〜11/21（土）6:00 に停止します。」を自動で付ける） */
export function noticeText(
  n: Pick<ActiveNotice, 'body' | 'maintenanceStart' | 'maintenanceEnd'>,
): string {
  if (n.maintenanceStart && n.maintenanceEnd) {
    const range = formatMaintenanceRange(n.maintenanceStart, n.maintenanceEnd);
    return `${messages.common.notice.stop(range)}${n.body}`;
  }
  return n.body;
}

/** お知らせ1件の見た目（帯と、SCR-16 のプレビューで共通）。文はすべてテキストとして描画する（XSS 対策）。 */
export function NoticeLine({
  text,
  collapsed = false,
}: {
  text: string;
  /** スマートフォン：1行に省略 */
  collapsed?: boolean;
}) {
  return (
    <p className={collapsed ? 'notice-line notice-line-collapsed' : 'notice-line'}>
      <span aria-hidden="true">ⓘ </span>
      <strong>{messages.common.notice.label}</strong>
      {/* 利用者が入力した文は、周りの文字の向きに影響させない（SEC-069） */}
      <span className="notice-text">
        <bdi>{text}</bdi>
      </span>
    </p>
  );
}

/** 帯の枠。SCR-16 のプレビューにも使う。 */
export function NoticeFrame({
  children,
  label = messages.common.notice.region,
}: {
  children: ReactNode;
  label?: string;
}) {
  return (
    <div className="notice-banner" role="region" aria-label={label}>
      {children}
    </div>
  );
}

/**
 * お知らせの帯（設計 5.2、DES-101・NFR-023）。全画面の最上部（ログイン画面を含む）。
 * 表示期間内のお知らせを新しい順に最大2件、超える分は「ほか N 件」で開く。閉じるボタンは付けない（知らせる義務）。
 * スマートフォンでは1行に省略し、押すと全文を開く。role="alert" は使わない（読み上げを割り込ませない）。
 * 取得に失敗したときは何も出さない（帯のための取得で画面を邪魔しない）。
 */
export function NoticeBanner() {
  const phone = useIsPhone();
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const { data } = useQuery({
    queryKey: ACTIVE_NOTICES_KEY,
    queryFn: ({ signal }) =>
      apiFetch<{ items: ActiveNotice[] }>('/notices/active', { signal, background: true }),
    // 60秒ごとの取り直しはやめた（SEC-070 ④）。変更確認（GET /sync）の global.notices で取り直す。
    // 変更確認を動かさない画面（プロジェクト・管理画面）では、画面に戻ったときに取り直す。
    // 表示期間の開始・終了の時刻が来ただけでは変更番号が進まず /sync では伝わらない（実装メモ B-83）ため、
    // 終了は端末で判定して消し、開始（これから表示されるお知らせ）は60秒間隔の取り直しで拾う。
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: SAFETY_REFRESH_MS,
  });

  const now = useNextExpiryClock(data?.items ?? []);
  const items = (data?.items ?? [])
    .filter((n) => new Date(n.displayUntil).getTime() > now)
    .sort((a, b) => b.displayFrom.localeCompare(a.displayFrom));
  if (items.length === 0) return null;

  const shown = showAll ? items : items.slice(0, MAX_SHOWN);
  const rest = items.length - MAX_SHOWN;

  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <NoticeFrame>
      {shown.map((n) => {
        const open = expanded.has(n.id);
        return (
          <div key={n.id} className="notice-item">
            <NoticeLine text={noticeText(n)} collapsed={phone && !open} />
            {phone ? (
              <Button
                variant="subtle"
                size="compact-xs"
                aria-expanded={open}
                onClick={() => toggle(n.id)}
              >
                {open ? messages.common.notice.collapse : messages.common.notice.expand}
              </Button>
            ) : null}
          </div>
        );
      })}
      {rest > 0 ? (
        <Button
          variant="subtle"
          size="compact-sm"
          aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)}
        >
          {showAll ? messages.common.notice.hideMore : messages.common.notice.more(rest)}
        </Button>
      ) : null}
    </NoticeFrame>
  );
}
