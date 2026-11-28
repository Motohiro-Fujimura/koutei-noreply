import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { messages } from '../messages';
import { SiteFooter } from './SiteFooter';

afterEach(cleanup);

const f = messages.footer;

describe('SiteFooter（設計 5.1.1。RV7-025）', () => {
  it('contentinfo（名前「このシステムについて」）の中に、利用目的・第三者のライセンス表記の 2 リンクがこの順で並ぶ', () => {
    render(<SiteFooter />);
    const footer = screen.getByRole('contentinfo', { name: f.label });
    const links = within(footer).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName(`${f.purpose}${f.newTabNote}`);
    expect(links[1]).toHaveAccessibleName(`${f.licenses}${f.newTabNote}`);
    // 項目の区切りの記号は使わない（読み上げで読まれる）。リストで並べる
    expect(within(footer).getAllByRole('listitem')).toHaveLength(2);
  });

  it('見出しは 7.1.2 の「このシステムの利用目的」と同じ文字', () => {
    expect(f.purpose).toBe(messages.auth.login.purposeTitle);
    expect(f.purpose).toBe('このシステムの利用目的');
  });

  it('リンク先は purpose.txt と third-party-notices.txt。新しいタブで開き、rel を付ける', () => {
    render(<SiteFooter />);
    const [purpose, licenses] = screen.getAllByRole('link');
    expect(purpose).toHaveAttribute('href', '/purpose.txt');
    expect(licenses).toHaveAttribute('href', '/third-party-notices.txt');
    for (const a of [purpose, licenses]) {
      expect(a).toHaveAttribute('target', '_blank');
      expect(a).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it('寄せ方（中央・左）と下部タブの下余白はクラスで切り替える', () => {
    const { rerender } = render(<SiteFooter />);
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveClass('app-footer');
    expect(footer).not.toHaveClass('app-footer-center');
    expect(footer).not.toHaveClass('app-footer-tabbar');
    rerender(<SiteFooter center />);
    expect(footer).toHaveClass('app-footer-center');
    expect(footer).not.toHaveClass('app-footer-tabbar');
    rerender(<SiteFooter tabbar />);
    expect(footer).toHaveClass('app-footer-tabbar');
    expect(footer).not.toHaveClass('app-footer-center');
  });
});
