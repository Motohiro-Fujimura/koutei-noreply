import { messages } from '../messages';
import { PageHeading } from './PageHeading';

/** 各 SCR の雛形。実装時に画面ごとのコンポーネントへ置き換える。 */
export function PlaceholderPage({ scrId, title }: { scrId: string; title: string }) {
  return (
    <section data-scr={scrId}>
      <PageHeading title={title} />
      <p>
        {scrId}：{messages.placeholder.note}
      </p>
    </section>
  );
}
