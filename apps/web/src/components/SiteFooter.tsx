import { messages } from '../messages';

/** ビルドで生成する第三者ライセンスの一覧（dist/third-party-notices.txt。third-party-notices.ts） */
export const NOTICES_URL = `${import.meta.env.BASE_URL}third-party-notices.txt`;
/** ビルドで生成する利用目的（dist/purpose.txt。purpose-txt.ts。文面は messages/purpose.ts の 1 か所） */
export const PURPOSE_URL = `${import.meta.env.BASE_URL}purpose.txt`;

const f = messages.footer;

/**
 * 共通のフッター（設計 5.1.1。RV7-025）。全画面の最下部（ログイン前・シェルのない SCR-E を含む）。
 * 2 つのリンクは静的なテキスト（画面の外）なので、通常のリンクで新しいタブに開く（入力中の値を失わない）。
 * - center：ログイン前の画面・制限状態（minimal）・シェルのない SCR-E は中央寄せ。それ以外は左寄せ。
 * - tabbar：スマートフォンの下部タブがある画面だけ、下余白を足す（タブに隠れない）。
 */
export function SiteFooter({
  center = false,
  tabbar = false,
}: {
  center?: boolean;
  tabbar?: boolean;
}) {
  const className = [
    'app-footer',
    center ? 'app-footer-center' : '',
    tabbar ? 'app-footer-tabbar' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <footer className={className} aria-label={f.label}>
      {/* list-style: none のリストを Safari（VoiceOver）がリストと読まなくなるため、役割を明示する（RVF-008） */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul className="app-footer-list" role="list">
        <li>
          <a href={PURPOSE_URL} target="_blank" rel="noopener noreferrer">
            {f.purpose}
            <span className="visually-hidden">{f.newTabNote}</span>
          </a>
        </li>
        <li>
          <a href={NOTICES_URL} target="_blank" rel="noopener noreferrer">
            {f.licenses}
            <span className="visually-hidden">{f.newTabNote}</span>
          </a>
        </li>
      </ul>
    </footer>
  );
}
