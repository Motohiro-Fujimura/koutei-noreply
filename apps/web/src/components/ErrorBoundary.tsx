import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isApiError } from '../api/problem';
import { ErrorDisplay, errorKindFromError } from './ErrorDisplay';

interface Props {
  children: ReactNode;
  /** 画面を移ったら復帰させるためのキー（例：location.pathname） */
  resetKey?: string;
}

interface State {
  error: unknown;
  hasError: boolean;
}

/**
 * 描画中の想定外の例外を SCR-E で受ける。スタックトレース・メッセージは画面に出さない（NFR-013）。
 * ApiError を投げた場合は状態コードに応じた種類（403・404・503 など）を出す。
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null, hasError: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, hasError: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    // 本番のログ送信は未実装（インクリメント7）。開発時のみコンソールへ。
    // eslint-disable-next-line no-console
    if (import.meta.env.DEV) console.error(error, info.componentStack);
  }

  override componentDidUpdate(prev: Props): void {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null, hasError: false });
    }
  }

  override render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    const { error } = this.state;
    return (
      <ErrorDisplay
        kind={errorKindFromError(error)}
        requestId={isApiError(error) ? error.requestId : undefined}
      />
    );
  }
}
