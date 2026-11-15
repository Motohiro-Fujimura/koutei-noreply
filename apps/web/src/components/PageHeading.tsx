import { useEffect, useRef } from 'react';
import { messages } from '../messages';

/**
 * 画面の h1。画面を移ったら焦点を移して読み上げさせ（設計 5.1・9.3）、<title> を画面名にする。
 */
export function PageHeading({ title }: { title: string }) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = `${title} - ${messages.appName}`;
    ref.current?.focus();
  }, [title]);

  return (
    <h1 ref={ref} tabIndex={-1}>
      <bdi>{title}</bdi>
    </h1>
  );
}
