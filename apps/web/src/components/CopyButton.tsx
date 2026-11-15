import { Button } from '@mantine/core';
import { useEffect, useState } from 'react';
import { copyText } from '../lib/clipboard';
import { messages } from '../messages';

/** コピーのボタン。結果は読み上げられる領域（role="status"）に出す。 */
export function CopyButton({
  value,
  label = messages.auth.form.copy,
  ariaLabel,
  guidance,
}: {
  value: string;
  label?: string;
  ariaLabel?: string;
  /** コピーしたあとに出す注意（SEC-057）。コピーの結果の表示が消えても残す */
  guidance?: string;
}) {
  const [result, setResult] = useState<'idle' | 'ok' | 'failed'>('idle');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (result === 'idle') return undefined;
    const id = window.setTimeout(() => setResult('idle'), 4000);
    return () => window.clearTimeout(id);
  }, [result]);

  return (
    <>
      <Button
        size="compact-sm"
        variant="default"
        type="button"
        aria-label={ariaLabel}
        onClick={() =>
          void copyText(value).then((ok) => {
            setResult(ok ? 'ok' : 'failed');
            if (ok) setCopied(true);
          })
        }
      >
        {label}
      </Button>
      <span role="status" aria-live="polite">
        {result === 'ok'
          ? messages.auth.form.copied
          : result === 'failed'
            ? messages.auth.form.copyFailed
            : ''}
      </span>
      {copied && guidance ? (
        <span role="note" className="copy-guidance">
          {guidance}
        </span>
      ) : null}
    </>
  );
}
