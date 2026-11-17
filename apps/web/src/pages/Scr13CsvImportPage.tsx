import { Button, Text } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/problem';
import { LoadErrorCard, LoadingRows } from '../components/LoadErrorCard';
import { PageHeading } from '../components/PageHeading';
import { useUnsavedGuard } from '../hooks/useDiscardGuard';
import { describeApiError, type ErrorText } from '../lib/apiMessage';
import { messages } from '../messages';
import { isUuid } from '../shared';
import { fetchImport, importKey, uploadCsv } from '../features/csvImport/api';
import { DoneStep } from '../features/csvImport/DoneStep';
import { splitErrors, type SplitErrors } from '../features/csvImport/errors';
import { ErrorsStep } from '../features/csvImport/ErrorsStep';
import { validateCsvFile } from '../features/csvImport/file';
import { ReviewStep } from '../features/csvImport/ReviewStep';
import { StepIndicator } from '../features/csvImport/StepIndicator';
import type { CommitResult, ImportSummary } from '../features/csvImport/types';
import { UploadStep } from '../features/csvImport/UploadStep';

const m = messages.csvImport;
const START_PATH = '/admin/csv-import';

/** ①②：ファイルを選んで検査する（URL に取り込みの識別子がないとき） */
function NewImport() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [errors, setErrors] = useState<ErrorText[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<SplitErrors | null>(null);
  const controller = useRef<AbortController | null>(null);

  // 選んだファイルを検査しないまま画面を離れるとき（設計 6.2。検査の結果の一覧を見ている間は対象外）
  const guard = useUnsavedGuard(file !== null && failure === null);

  const inspect = async () => {
    setNotice(null);
    const problem = validateCsvFile(file);
    if (problem || !file) {
      setErrors([{ message: problem ?? m.upload.noFile }]);
      return;
    }
    setErrors([]);
    setInspecting(true);
    const ctl = new AbortController();
    controller.current = ctl;
    try {
      const summary = await uploadCsv(file, ctl.signal);
      queryClient.setQueryData(importKey(summary.id), summary);
      guard.bypass();
      void navigate(`${START_PATH}/${encodeURIComponent(summary.id)}`);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setNotice(m.upload.inspectCancelled);
      } else if (isApiError(e) && e.code === 'CSV_VALIDATION_FAILED') {
        const split = splitErrors(e.errors, e);
        if (split.rows.length > 0) {
          setFailure(split);
        } else {
          // 行に結びつかない誤り（見出し行がない・文字コード・行数の超過など）は上部の警告に出す（7.13.2）
          const texts = split.file.map((x) => ({
            message: x.hint ? `${x.message} ${x.hint}` : x.message,
          }));
          setErrors(texts.length > 0 ? texts : [{ message: e.detail ?? e.title }]);
        }
      } else if (isApiError(e) && e.isNetworkError) {
        setErrors([{ message: m.upload.failed }]);
      } else {
        setErrors([describeApiError(e)]);
      }
    } finally {
      controller.current = null;
      setInspecting(false);
    }
  };

  return (
    <>
      <StepIndicator current={failure ? 2 : 1} />
      {failure ? (
        <ErrorsStep
          rows={failure.rows}
          total={failure.total}
          truncated={failure.truncated}
          fileLevel={failure.file}
          onReselect={() => {
            setFailure(null);
            setFile(null);
            setErrors([]);
          }}
        />
      ) : (
        <UploadStep
          file={file}
          onFile={(f) => {
            setFile(f);
            setErrors([]);
            setNotice(null);
          }}
          inspecting={inspecting}
          onInspect={() => void inspect()}
          onCancelInspect={() => controller.current?.abort()}
          errors={errors}
          notice={notice}
        />
      )}
      {guard.dialog}
    </>
  );
}

/** 取り込みが使えない（期限切れ・破棄済み・他の管理者のもの）とき */
function Unavailable({ notFound }: { notFound: boolean }) {
  const navigate = useNavigate();
  return (
    <section aria-labelledby="csv-expired-heading">
      <h2 id="csv-expired-heading" className="step-heading">
        {m.expired.title}
      </h2>
      <div role="alert" className="error-card">
        <Text>{notFound ? m.expired.notFound : m.expired.body}</Text>
      </div>
      <Button mt="md" onClick={() => void navigate(START_PATH)}>
        {m.expired.restart}
      </Button>
    </section>
  );
}

/** ③④：URL の取り込みの識別子から続ける（再読み込み・開き直しても検査済みの段階から。設計 7.13.1） */
function ImportById({ id }: { id: string }) {
  const navigate = useNavigate();
  const valid = isUuid(id);
  const [done, setDone] = useState<{ result: CommitResult; summary: ImportSummary } | null>(null);
  const query = useQuery({
    queryKey: importKey(id),
    queryFn: ({ signal }) => fetchImport(id, signal),
    enabled: valid,
    staleTime: 60_000,
    // 入力中（対応付けの選択）の画面を、焦点の戻りで作り直さない
    refetchOnWindowFocus: false,
  });

  if (!valid) return <Unavailable notFound />;
  const error = query.error;
  if (isApiError(error) && (error.code === 'IMPORT_EXPIRED' || error.status === 404)) {
    return <Unavailable notFound={error.status === 404} />;
  }

  const another = () => void navigate(START_PATH);

  if (done) {
    return (
      <>
        <StepIndicator current={4} />
        <DoneStep summary={done.summary} result={done.result} onAnother={another} />
      </>
    );
  }
  if (!query.data) {
    if (query.isError) {
      return (
        <LoadErrorCard
          message={m.review.loadFailed}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      );
    }
    return <LoadingRows label={messages.loading} rows={4} />;
  }
  const summary = query.data;
  if (summary.status === 'committed') {
    return (
      <>
        <StepIndicator current={4} />
        <DoneStep summary={summary} result={null} onAnother={another} />
      </>
    );
  }
  if (summary.status === 'discarded') return <Unavailable notFound={false} />;
  return (
    <>
      <StepIndicator current={3} />
      <ReviewStep summary={summary} onCommitted={setDone} />
    </>
  );
}

/** SCR-13 CSV 取り込み（DES-018・DES-123）。管理者・PC のみ（入口の AdminGate）。 */
export function CsvImportPage() {
  const { importId } = useParams();
  return (
    <section data-scr="SCR-13">
      <PageHeading title={m.title} />
      {importId ? <ImportById key={importId} id={importId} /> : <NewImport />}
    </section>
  );
}
