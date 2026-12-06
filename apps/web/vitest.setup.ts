import '@testing-library/jest-dom/vitest';
import { notifications } from '@mantine/notifications';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

// 描画の待ち時間：既定の1秒では jsdom + Mantine で足りないことがあるため 4 秒にする（RV1-010。長すぎる値は遅延の後退を隠す）
configure({ asyncUtilTimeout: 4000 });

// 通知（@mantine/notifications）は、モジュールに1つのストアに入り、cleanup() で画面を外しても消えない。
// 残すと次の試験で描き直され、同じ文言の通知・role="alert" が重なる（BUG-014）。試験の前後で空にする
// （前：試験の後に遅れて出た通知も持ち越さない）。
beforeEach(() => {
  notifications.clean();
});

afterEach(() => {
  cleanup();
  notifications.clean();
  vi.restoreAllMocks();
});

// Mantine が使う matchMedia / ResizeObserver / scrollIntoView の代替（jsdom にない）。
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  addListener: () => undefined,
  removeListener: () => undefined,
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};
Element.prototype.scrollIntoView ??= () => undefined;

// Mantine の Textarea（autosize）が document.fonts を使う（jsdom にない）。
if (!('fonts' in document)) {
  Object.defineProperty(document, 'fonts', {
    value: { addEventListener: () => undefined, removeEventListener: () => undefined },
    configurable: true,
  });
}
