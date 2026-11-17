import { messages } from '../../messages';

const m = messages.csvImport;

/** 段階の表示（設計 7.13.1）。現在の段階は色だけにせず、文字「現在」と aria-current で示す。 */
export function StepIndicator({ current }: { current: 1 | 2 | 3 | 4 }) {
  return (
    <nav aria-label={m.stepsLabel}>
      <ol className="csv-steps">
        {m.steps.map((label, i) => {
          const n = i + 1;
          const isCurrent = n === current;
          return (
            <li
              key={label}
              className="csv-step"
              data-state={isCurrent ? 'current' : n < current ? 'done' : 'todo'}
              {...(isCurrent ? { 'aria-current': 'step' as const } : {})}
            >
              <span aria-hidden="true">{['①', '②', '③', '④'][i]}</span>
              {label}
              {isCurrent ? <span className="csv-step-now">（{m.current}）</span> : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
