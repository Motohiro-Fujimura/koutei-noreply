import { useCallback } from 'react';

/**
 * Mantine の Modal は role="dialog" 固定のため、確認・警告のダイアログ（設計 5.7・5.8・5.13）では
 * 本文に付けた ref から外側のダイアログ要素を探して role="alertdialog" に直す。
 */
export function useAlertDialogRole() {
  return useCallback((el: HTMLElement | null) => {
    el?.closest('[role="dialog"]')?.setAttribute('role', 'alertdialog');
  }, []);
}
