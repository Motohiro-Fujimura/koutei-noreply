import { createTheme, type MantineColorsTuple } from '@mantine/core';

/** 設計 8.1 のトークンを Mantine のテーマに合わせる。値は styles.css の CSS 変数と同じ。 */
const FONT_FAMILY =
  '"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic UI","Meiryo",system-ui,sans-serif';

// --c-accent #3d6b5f を 7 番（primaryShade）に置く 10 段階。
const accent: MantineColorsTuple = [
  '#f4faf7',
  '#e2ede8',
  '#c6dbd3',
  '#a6c6ba',
  '#86b0a1',
  '#659a88',
  '#51806f',
  '#3d6b5f',
  '#315a4f',
  '#264840',
];

export const theme = createTheme({
  primaryColor: 'accent',
  primaryShade: 7,
  colors: { accent },
  fontFamily: FONT_FAMILY,
  headings: { fontFamily: FONT_FAMILY, fontWeight: '800' },
  defaultRadius: 'sm',
  radius: { sm: '6px', md: '8px', lg: '14px' },
  // 焦点の輪は常に表示（設計 8.4）。色は styles.css の --c-focus。
  focusRing: 'always',
  black: '#26221a',
  white: '#fffdf8',
  fontSizes: { xs: '12px', sm: '13px', md: '14px', lg: '16px', xl: '20px' },
  spacing: { xs: '4px', sm: '8px', md: '12px', lg: '16px', xl: '24px' },
  respectReducedMotion: true,
});
