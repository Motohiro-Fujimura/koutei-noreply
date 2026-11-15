import { Alert, Anchor, List } from '@mantine/core';
import { messages } from '../messages';

/**
 * 送信後の誤りのまとめ（設計 6.2・WCAG 3.3.1）。各項目へのリンクにする。
 */
export function FormErrorSummary({
  items,
  fieldId,
}: {
  items: { field: string; message: string }[];
  fieldId: (field: string) => string;
}) {
  if (items.length === 0) return null;
  return (
    <Alert color="red" role="alert" title={messages.auth.form.summary(items.length)} mb="md">
      <List size="sm" spacing={4} listStyleType="none" pl={0}>
        {items.map((item) => (
          <List.Item key={item.field}>
            <Anchor
              href={`#${fieldId(item.field)}`}
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(fieldId(item.field))?.focus();
              }}
            >
              {item.message}
            </Anchor>
          </List.Item>
        ))}
      </List>
    </Alert>
  );
}
