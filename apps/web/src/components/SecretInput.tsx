import { Button, TextInput, type TextInputProps } from '@mantine/core';
import { useState } from 'react';
import { messages } from '../messages';

type Props = Omit<TextInputProps, 'type' | 'rightSection' | 'label' | 'required'> & {
  id: string;
  /** ラベル（「（必須）」は自動で付ける） */
  label: string;
  required?: boolean;
};

/**
 * パスワード・秘密の入力欄。［表示］で文字を見られる（設計 7.1・7.4）。貼り付けは許可する。
 * ラベルに「（必須）」の文字を付け、`*` だけにしない（設計 6.2）。
 */
export function SecretInput({ label, required = true, ...rest }: Props) {
  const [shown, setShown] = useState(false);
  return (
    <TextInput
      {...rest}
      type={shown ? 'text' : 'password'}
      label={required ? `${label}${messages.auth.form.required}` : label}
      aria-required={required}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      rightSectionWidth={64}
      rightSectionPointerEvents="all"
      rightSection={
        <Button
          type="button"
          size="compact-sm"
          variant="subtle"
          aria-pressed={shown}
          aria-label={`${label}を表示する`}
          onClick={() => setShown((v) => !v)}
        >
          {messages.auth.form.show}
        </Button>
      }
    />
  );
}
