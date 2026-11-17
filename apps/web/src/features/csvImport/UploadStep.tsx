import { Button, Group, Text } from '@mantine/core';
import { useRef, useState, type DragEvent } from 'react';
import { messages } from '../../messages';
import { FormAlert } from '../../components/FormAlert';
import type { ErrorText } from '../../lib/apiMessage';
import { formatSize } from './file';

const m = messages.csvImport.upload;

/**
 * ① ファイルを選ぶ（設計 7.13.2）。ドロップだけに頼らず、［ファイルを選ぶ］ボタンをキーボードで使えるようにする
 * （WCAG 2.5.7 のドラッグの代替）。検査中は進行の表示と［やめる］。
 */
export function UploadStep({
  file,
  onFile,
  inspecting,
  onInspect,
  onCancelInspect,
  errors,
  notice,
}: {
  file: File | null;
  onFile: (file: File | null) => void;
  inspecting: boolean;
  onInspect: () => void;
  onCancelInspect: () => void;
  /** 画面での検査・ファイル全体の誤り・通信の失敗（role="alert"） */
  errors: ErrorText[];
  /** 検査をやめた旨など（role="status"） */
  notice: string | null;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setOver(false);
    if (inspecting) return;
    const dropped = e.dataTransfer.files[0];
    if (dropped) onFile(dropped);
  };

  return (
    <section aria-labelledby="csv-upload-heading">
      <h2 id="csv-upload-heading" className="step-heading">
        {m.heading}
      </h2>
      {errors.map((error, i) => (
        <FormAlert key={i} tone="error" error={error} />
      ))}
      {notice ? <FormAlert tone="info">{notice}</FormAlert> : null}

      <div
        className="csv-drop"
        data-over={over}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <Text>{m.dropZone}</Text>
        {/* 見えない入力。キーボードでは下のボタンから開く */}
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          className="visually-hidden"
          tabIndex={-1}
          aria-label={m.pick}
          data-testid="csv-file-input"
          onChange={(e) => {
            onFile(e.currentTarget.files?.[0] ?? null);
          }}
          onClick={(e) => {
            // 同じファイルを選び直しても変更の通知が出るようにする
            e.currentTarget.value = '';
          }}
        />
        <Button
          variant="default"
          mt="sm"
          disabled={inspecting}
          onClick={() => input.current?.click()}
        >
          {m.pick}
        </Button>
        <Text mt="sm" role="status" aria-live="polite">
          {file ? m.selected(file.name, formatSize(file.size)) : m.none}
        </Text>
      </div>

      <ul className="csv-notes">
        {m.notes.map((n) => (
          <li key={n}>{n}</li>
        ))}
        <li>{m.guide}</li>
      </ul>

      <Group mt="md" gap="sm" align="center">
        <Button onClick={onInspect} loading={inspecting} loaderProps={{ size: 'xs' }}>
          {m.inspect}
        </Button>
        {inspecting ? (
          <>
            <Text role="status">{m.inspecting}</Text>
            <Button variant="default" onClick={onCancelInspect}>
              {m.cancelInspect}
            </Button>
          </>
        ) : null}
      </Group>
    </section>
  );
}
