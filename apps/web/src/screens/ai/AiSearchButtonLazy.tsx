import { lazy, Suspense } from 'react';

const Button = lazy(() => import('./AiSearchButton.tsx').then((m) => ({ default: m.AiSearchButton })));

/** The AI search button beside the search field, loaded apart: it brings the AI strings and styles, which the first load does without. */
export function AiSearchButton() {
  return (
    <Suspense fallback={null}>
      <Button />
    </Suspense>
  );
}
