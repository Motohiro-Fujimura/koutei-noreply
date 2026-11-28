/**
 * このシステムの利用目的（NFR-020。設計 5.1.1・7.1.2）の文面。**この 1 か所だけ**に書く。
 * 画面内の文（`messages.auth.login.purpose`）と、ビルドで出す静的な `purpose.txt`（`purpose-txt.ts`）の両方がここを読む。
 * このファイルは Vite の設定（Node）からも読むので、他のモジュールを import しない。
 */
export const PURPOSE_TITLE = 'このシステムの利用目的';

/**
 * 書き方の制約（docker/verify-image.sh の `expected_purpose` が sed で読む）：
 * `export const PURPOSE_TEXT =` の**次の行**に、**1 つの一重引用符の文字列**を **1 行で**書き、`';` で終える。
 * 文の中にバックスラッシュ（`\`）と一重引用符は使わない。この形を変えるときは verify-image.sh も直す。
 */
export const PURPOSE_TEXT =
  'このシステムは、プロジェクトの工程とタスクを管理するために使います。ログインID・表示名と、操作の記録（変更履歴・監査ログ）を保有します。詳しくは管理者にお問い合わせください。';

/** `purpose.txt` の中身：見出し 1 行・空行・本文（UTF-8・改行 LF・末尾に改行 1 つ） */
export function renderPurposeFile(): string {
  return `${PURPOSE_TITLE}\n\n${PURPOSE_TEXT}\n`;
}
