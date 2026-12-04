import { Button } from '@plimail/ui';
import { t } from '../strings.ts';
import s from './Onboarding.module.css';

/** The first screen of a new user: what to do next in one sentence, and the way out. */
export function WelcomeStep({ onStart, onSkip }: { onStart: () => void; onSkip: () => void }) {
  const w = t.onboarding.welcome;
  return (
    <section className={s.welcome} aria-labelledby="welcome-title">
      <h1 id="welcome-title" className={s.title}>
        {w.title}
      </h1>
      <p className={s.sub}>{w.sub}</p>
      <ol className={s.outline}>
        {w.outline.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ol>
      <div className={s.actions}>
        <Button variant="primary" onPress={onStart} autoFocus>
          {w.start}
        </Button>
        <Button onPress={onSkip}>{w.skip}</Button>
      </div>
    </section>
  );
}
