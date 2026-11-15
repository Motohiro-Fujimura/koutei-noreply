import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useBlocker } from 'react-router';
import { DiscardConfirm } from '../components/DiscardConfirm';

/**
 * ダイアログ内のフォームを閉じる操作（キャンセル・Esc・×）で、入力が変わっていれば破棄の確認を出す（設計 6.2）。
 * 変わっていなければそのまま閉じる。
 */
export function useDiscardClose(
  dirty: boolean,
  onClose: () => void,
): { requestClose: () => void; discardDialog: ReactNode } {
  const [asking, setAsking] = useState(false);
  const requestClose = useCallback(() => {
    if (dirty) setAsking(true);
    else onClose();
  }, [dirty, onClose]);
  const discardDialog = (
    <DiscardConfirm
      opened={asking}
      onDiscard={() => {
        setAsking(false);
        onClose();
      }}
      onBack={() => setAsking(false)}
    />
  );
  return { requestClose, discardDialog };
}

/**
 * 画面を離れる操作（別の画面へ移る・ブラウザの戻る・タブを閉じる）で、入力が変わっていれば破棄の確認を出す（設計 6.2・6.3）。
 * 保存に成功して自分で移るときは、先に `bypass()` を呼ぶ（状態の反映を待たずに通す）。
 */
export function useUnsavedGuard(dirty: boolean): { bypass: () => void; dialog: ReactNode } {
  const bypassRef = useRef(false);

  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty &&
      !bypassRef.current &&
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search),
  );

  useEffect(() => {
    if (!dirty) return undefined;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // 古いブラウザ（Safari の一部の版など）は returnValue がないと確認を出さない（RV2-012）
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const dialog = (
    <DiscardConfirm
      opened={blocker.state === 'blocked'}
      onDiscard={() => {
        if (blocker.state === 'blocked') blocker.proceed();
      }}
      onBack={() => {
        if (blocker.state === 'blocked') blocker.reset();
      }}
    />
  );
  return {
    bypass: () => {
      bypassRef.current = true;
    },
    dialog,
  };
}
