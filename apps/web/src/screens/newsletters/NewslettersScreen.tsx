// The Newsletters page: one line per sender of the last 90 days, « Se désabonner » and one question. Nothing is asked
// of a sender before the person says so.
import { route } from '@plimail/client';
import { Button, EmptyState, Skeleton } from '@plimail/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, useSyncExternalStore } from 'react';
import { Heading, Input, SearchField } from 'react-aria-components';
import { AccountDot, type AccountMark, accountMarks } from '../../accounts/AccountDot.tsx';
import { api, useAccounts } from '../../app/api.ts';
import { ConfirmDialog, Frame } from '../mail/Dialogs.tsx';
import { Favicon } from '../mail/Favicon.tsx';
import d from '../mail/MailScreen.module.css';
import { requireNetwork } from '../mail/queries.ts';
import { again, block, finish, leave, NEWSLETTERS_KEY, type OldMails } from './actions.ts';
import { rate, type Section, type Sender, sectionOf, when } from './model.ts';
import s from './Newsletters.module.css';
import { tn } from './strings.ts';

const subscribeOnline = (onChange: () => void) => {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
};
const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine !== false);

/** The second line of a sender, and whether it asks for attention. */
function status(x: Sender): { text: string; warn?: boolean } {
  const section = sectionOf(x);
  if (section === 'subscriptions') return { text: x.address };
  if (x.blocked) return { text: tn.blocked };
  if (x.writesAgain !== null) return { text: tn.writesAgain(x.writesAgain), warn: true };
  if (section === 'left') return { text: tn.mayStill };
  if (x.doubtful) return { text: tn.doubtful, warn: true };
  if (x.state === 'page') return { text: tn.pageOpened(when(x.stateAt)) };
  if (x.state === 'mail') return { text: tn.mailReady(when(x.stateAt)) };
  return { text: tn.failed, warn: true };
}

function Row({
  sender: x,
  mark,
  onLeave,
  onBlock,
}: {
  sender: Sender;
  mark: AccountMark | undefined;
  onLeave: () => void;
  onBlock: () => void;
}) {
  const qc = useQueryClient();
  const section = sectionOf(x);
  const line = status(x);
  const named = (action: string) => `${action}, ${x.name}`;
  const online = (run: () => void) => () => {
    if (requireNetwork()) run();
  };
  const blockButton = (
    <Button aria-label={named(tn.block)} onPress={online(onBlock)}>
      {tn.block}
    </Button>
  );
  const retryLabel = x.state === 'mail' ? tn.writeAgain : x.state === 'page' ? tn.openAgain : tn.openPage;
  return (
    <li className={s.row} data-section={section}>
      <Favicon email={x.address} />
      <span className={s.who}>
        <span className={s.name}>{x.name}</span>
        <span className={line.warn ? s.warn : s.sub}>{line.text}</span>
      </span>
      {section === 'subscriptions' ? (
        <>
          <span className={s.rate}>
            <span>{rate(x.count)}</span>
            <span>{tn.readOf(x.read, x.count)}</span>
          </span>
          <span className={s.account}>
            {mark ? (
              <>
                {mark.color ? <AccountDot color={mark.color} /> : null}
                {mark.name}
              </>
            ) : null}
          </span>
        </>
      ) : null}
      <span className={s.actions}>
        {section === 'subscriptions' ? (
          x.method === 'none' ? (
            blockButton
          ) : (
            <Button aria-label={named(tn.unsubscribe)} onPress={online(onLeave)}>
              {tn.unsubscribe}
            </Button>
          )
        ) : section === 'left' ? (
          x.blocked ? null : (
            <span className={s.done}>✓ {tn.doneOn(when(x.stateAt))}</span>
          )
        ) : x.doubtful || x.writesAgain !== null ? (
          blockButton
        ) : x.lastMessageId ? (
          <>
            {x.method === 'none' ? null : (
              <Button aria-label={named(retryLabel)} onPress={online(() => void again(qc, x))}>
                {retryLabel}
              </Button>
            )}
            <Button aria-label={named(tn.done)} onPress={online(() => void finish(qc, x))}>
              {tn.done}
            </Button>
          </>
        ) : null}
      </span>
    </li>
  );
}

/** The one question: what happens, and what becomes of the old mails (kept unless said otherwise). */
function Question({
  sender,
  onCancel,
  onConfirm,
}: {
  sender: Sender;
  onCancel: () => void;
  onConfirm: (old: OldMails) => void;
}) {
  const [old, setOld] = useState<OldMails>('keep');
  const text =
    sender.method === 'one-click'
      ? tn.askOneClick(sender.name)
      : sender.method === 'page'
        ? tn.askPage(sender.site ?? sender.address)
        : tn.askMail;
  return (
    <Frame open onCancel={onCancel} role="dialog">
      <Heading slot="title" className={d.dialogTitle}>
        {tn.askTitle(sender.name)}
      </Heading>
      <p className={d.dialogText}>
        {text}
        {sender.unchecked ? ` ${tn.unchecked}` : ''}
      </p>
      {sender.count > 0 ? (
        <label className={s.old}>
          <span>{tn.oldMails(sender.count)}</span>
          <select className={s.select} value={old} onChange={(e) => setOld(e.target.value as OldMails)}>
            <option value="keep">{tn.keep}</option>
            <option value="archive">{tn.archive}</option>
            <option value="trash">{tn.trash}</option>
          </select>
        </label>
      ) : null}
      <div className={d.dialogActions}>
        <Button onPress={onCancel}>{tn.cancel}</Button>
        <Button variant="primary" autoFocus onPress={() => onConfirm(old)}>
          {tn.unsubscribe}
        </Button>
      </div>
    </Frame>
  );
}

const SECTIONS: readonly [Section, () => string][] = [
  ['watch', () => tn.watch],
  ['subscriptions', () => tn.subscriptions],
  ['left', () => tn.left],
];

export function NewslettersScreen() {
  const qc = useQueryClient();
  const online = useOnline();
  const accounts = useAccounts();
  const list = useQuery({
    queryKey: NEWSLETTERS_KEY,
    queryFn: ({ signal }) => api.call(route('mail.newsletters'), {}, { signal }),
    staleTime: 60_000,
  });
  const [find, setFind] = useState('');
  const [asked, setAsked] = useState<Sender | null>(null);
  const [blocking, setBlocking] = useState<Sender | null>(null);
  const marks = accountMarks(accounts.data);
  const needle = find.trim().toLowerCase();
  const senders = list.data?.senders ?? [];
  const found = needle
    ? senders.filter((x) => `${x.name} ${x.address}`.toLowerCase().includes(needle))
    : senders;

  let body: React.ReactNode;
  if (!list.data) {
    body = !online ? (
      <EmptyState title={tn.offlineEmpty} />
    ) : list.isError ? (
      <EmptyState
        title={tn.loadError}
        action={<Button onPress={() => void list.refetch()}>{tn.retry}</Button>}
      />
    ) : (
      <div className={s.loading} role="status" aria-label={tn.loading}>
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} height={57} />
        ))}
      </div>
    );
  } else if (senders.length === 0) {
    body = <EmptyState title={tn.empty} description={tn.emptyHint} />;
  } else {
    body = (
      <>
        {found.length === 0 ? <p className={s.note}>{tn.noMatch}</p> : null}
        {SECTIONS.map(([section, title]) => {
          const rows = found.filter((x) => sectionOf(x) === section);
          if (rows.length === 0) return null;
          return (
            <section key={section} aria-labelledby={`news-${section}`}>
              <h2 className={s.sectionTitle} id={`news-${section}`}>
                {title()}
              </h2>
              <ul className={s.list}>
                {rows.map((x) => (
                  <Row
                    key={`${x.accountId} ${x.address}`}
                    sender={x}
                    mark={marks?.get(x.accountId)}
                    onLeave={() => setAsked(x)}
                    onBlock={() => setBlocking(x)}
                  />
                ))}
              </ul>
            </section>
          );
        })}
        {list.data.truncated ? <p className={s.note}>{tn.truncated(senders.length)}</p> : null}
      </>
    );
  }

  return (
    <div className={s.screen}>
      <div className={s.page}>
        <header className={s.head}>
          <h1 className={s.title}>{tn.title}</h1>
          <SearchField className={s.search} aria-label={tn.search} value={find} onChange={setFind}>
            <Input className={s.searchInput} placeholder={tn.search} />
          </SearchField>
        </header>
        {!online && list.data ? (
          <p className={s.note} role="status">
            {tn.offline}
          </p>
        ) : null}
        {body}
      </div>
      {asked ? (
        <Question
          sender={asked}
          onCancel={() => setAsked(null)}
          onConfirm={(old) => {
            setAsked(null);
            if (requireNetwork()) void leave(qc, asked, old);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={blocking !== null}
        title={tn.blockTitle(blocking?.name ?? '')}
        body={tn.blockBody}
        confirm={tn.block}
        onCancel={() => setBlocking(null)}
        onConfirm={() => {
          if (blocking) void block(qc, blocking);
          setBlocking(null);
        }}
      />
    </div>
  );
}
