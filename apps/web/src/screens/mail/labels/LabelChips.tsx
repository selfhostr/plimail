// The labels of a message as small chips: a dot in the label's colour and its name. The list shows a few and
// counts the rest; the reading pane shows them all, larger.
import type { CSSProperties } from 'react';
import c from './LabelChips.module.css';
import { useLabelMap } from './labels.ts';
import { lb } from './strings.ts';

export function LabelChips({
  ids,
  max = 3,
  large = false,
}: {
  ids: readonly string[] | undefined;
  max?: number;
  large?: boolean;
}) {
  const byId = useLabelMap();
  const labels = (ids ?? []).flatMap((id) => byId.get(id) ?? []);
  if (labels.length === 0) return null;
  const shown = labels.slice(0, max);
  const rest = labels.length - shown.length;
  return (
    // biome-ignore lint/a11y/useSemanticElements: phrasing content inside the row's link, where a <ul> may not go
    <span role="list" aria-label={lb.chips} className={`${c.chips} ${large ? c.big : ''}`} data-label-chips>
      {shown.map((l) => (
        // biome-ignore lint/a11y/useSemanticElements: see the list above
        <span
          key={l.id}
          role="listitem"
          className={c.chip}
          style={{ '--label': l.color } as CSSProperties}
          title={l.name}
          data-label={l.id}
        >
          <span className={c.dot} aria-hidden="true" />
          <span>{l.name}</span>
        </span>
      ))}
      {rest > 0 ? (
        // biome-ignore lint/a11y/useSemanticElements: see the list above
        <span
          role="listitem"
          className={c.more}
          title={labels
            .slice(max)
            .map((l) => l.name)
            .join(', ')}
        >
          {lb.more(rest)}
        </span>
      ) : null}
    </span>
  );
}
