import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { apiFetch } from '../api/client';
import { resetActivity } from '../api/activity';
import { setCsrfToken } from '../api/csrf';
import type { LoginNotice } from '../api/session';

/** ログアウト（API 4.1 #2）。成否にかかわらず、画面側の状態を捨ててログイン画面へ戻す。 */
export function useLogout(notice: LoginNotice | null = 'loggedOut') {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: () => apiFetch('/auth/logout', { method: 'POST' }),
    onSettled: () => {
      setCsrfToken(null);
      resetActivity();
      queryClient.clear();
      void navigate('/login', { replace: true, state: notice ? { notice } : undefined });
    },
  });
}
