// Until the mail screen lands (PR #219), `/mail` is a placeholder; while compose is open it is laid out
// as the mail screen will be: the list column on the left, compose in place of the reading pane.
// With #219, `MailScreen` renders `<ComposePane />` instead of `<ReadingPane />` while
// `useCompose((s) => s.session)` is set, and this file goes away.
import { IconMail } from '@plimail/ui';
import { Placeholder } from '../Placeholder.tsx';
import { ComposePane } from './ComposePane.tsx';
import s from './MailWithCompose.module.css';
import { useCompose } from './store.ts';

export function MailWithCompose({ title }: { title: string }) {
  const composing = useCompose((st) => st.session !== null);
  if (!composing) return <Placeholder title={title} icon={<IconMail />} />;
  return (
    <div className={s.split}>
      <div className={s.list}>
        <Placeholder title={title} icon={<IconMail />} />
      </div>
      <ComposePane />
    </div>
  );
}
