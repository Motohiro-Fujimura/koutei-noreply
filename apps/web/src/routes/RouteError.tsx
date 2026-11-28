import { isRouteErrorResponse, useRouteError } from 'react-router';
import { isApiError } from '../api/problem';
import { ErrorDisplay, errorKindFromError } from '../components/ErrorDisplay';
import { SiteFooter } from '../components/SiteFooter';

/** ルーターが受けた例外（読み込み・描画の失敗）の表示。内部の情報は出さない。 */
export function RouteError() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <>
        <ErrorDisplay kind="notFound" />
        <SiteFooter center />
      </>
    );
  }
  return (
    <>
      <ErrorDisplay
        kind={errorKindFromError(error)}
        requestId={isApiError(error) ? error.requestId : undefined}
      />
      <SiteFooter center />
    </>
  );
}
