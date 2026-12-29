// The burst is loaded when the first one plays (the first load of the app does not carry it).
import { Suspense } from 'react';
import { lazy } from '../app/lazyFile.tsx';
import type { ChipMotion } from './motion.ts';

const Burst = lazy(() => import('./Burst.tsx'));

export function BurstLazy({ emoji, motion }: { emoji: string; motion: ChipMotion | undefined }) {
  if (motion !== 'new' && motion !== 'more') return null;
  return (
    <Suspense fallback={null}>
      <Burst emoji={emoji} motion={motion} />
    </Suspense>
  );
}
