import { ApiError, buildPath, route } from '@plimail/client';
import {
  Button,
  EmptyState,
  IconArchive,
  IconButton,
  IconDownload,
  IconMail,
  IconTrash,
  Skeleton,
} from '@plimail/ui';
import { type ReactNode, useState } from 'react';
import { Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { AccountTag, accountMarks } from '../../accounts/AccountDot.tsx';
import { useAccounts } from '../../app/api.ts';
import { useReactions } from '../../reactions/queries.ts';
import { ReactionList, ReactionPicker } from '../../reactions/Reactions.tsx';
import { Marked } from '../../search/Highlight.tsx';
import { t } from '../../strings.ts';
import { useReadAssistant } from '../ai/ReadAssistant.tsx';
import { InvitationCard } from '../calendar/InvitationCard.tsx';
import { textToParagraphs } from '../compose/mailto.ts';
import { openCompose } from '../compose/store.ts';
import { useAutoRead } from './autoRead.ts';
import { BodyFrame, type BodyTheme } from './BodyFrame.tsx';
import type { Detail } from './cache.ts';
import { extLabel, fileSize, fullDate, initial, readingDate, recipients, senderLabel } from './format.ts';
import { IconContrast, IconMore, IconReply } from './icons.tsx';
import type { Entry } from './items.ts';
import type { MailActions } from './queries.ts';
import { useBody, useMessage } from './queries.ts';
import s from './ReadingPane.module.css';

type Props = {
  id: string | undefined;
  /** Messages in the open message's thread, from its list row. */
  threadCount: number;
  ownAddresses: ReadonlySet<string>;
  now: Date;
  actions: MailActions;
  onArchive: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
};

export function entryOfDetail(d: Detail): Entry {
  return { id: d.id, accountId: d.account_id, folder: d.folder, isRead: d.is_read, isStarred: d.is_starred };
}

export function ReadingPane(props: Props) {
  const { id } = props;
  const message = useMessage(id);
  const detail = message.data?.id === id ? message.data : undefined;

  // Opening a message marks it read as the user's setting says (Réglages > Général).
  useAutoRead(detail, props.actions.setRead);

  // "Rédiger une réponse" opens Écrire on a reply that starts with the assistant's text.
  const assistant = useReadAssistant(detail ? { id: detail.id, messageId: detail.message_id } : undefined, {
    onReplyDraft: (text) => {
      if (detail)
        openCompose({ mode: 'reply', messageId: detail.id, prefill: { html: textToParagraphs(text), text } });
    },
  });

  return (
    <section className={s.pane} aria-label={t.messages.reading}>
      <header className={s.toolbar}>
        <div className={s.spacer} />
        {detail ? <Toolbar detail={detail} ai={assistant.menu} {...props} /> : null}
      </header>
      {!id ? (
        <div className={s.empty}>
          <EmptyState
            level={2}
            icon={<IconMail />}
            title={t.messages.noSelection}
            description={t.messages.noSelectionHint}
          />
        </div>
      ) : message.isError && !detail ? (
        <div className={s.empty}>
          <p role="alert" className={s.error}>
            {message.error instanceof ApiError && message.error.status === 404
              ? t.messages.messageNotFound
              : t.messages.messageError}
          </p>
          <Button onPress={() => void message.refetch()}>{t.retry}</Button>
        </div>
      ) : !detail ? (
        <div role="status" aria-label={t.loading} className={s.article}>
          <Skeleton width="60%" height={24} />
          <Skeleton width="40%" />
          <Skeleton width="90%" />
        </div>
      ) : (
        <Message key={detail.id} detail={detail} ai={assistant.panel} {...props} />
      )}
    </section>
  );
}

function Toolbar({ detail, ai, actions, onArchive, onDelete }: Props & { detail: Detail; ai: ReactNode }) {
  const entry = entryOfDetail(detail);
  return (
    <>
      <MenuTrigger>
        <IconButton aria-label={t.messages.replyMenu} icon={<IconReply />} />
        <Popover placement="bottom end" className={s.popover}>
          <Menu
            className={s.menu}
            onAction={(key) => {
              if (key === 'reply' || key === 'replyAll' || key === 'forward')
                openCompose({ mode: key, messageId: detail.id });
            }}
          >
            <MenuItem id="reply" className={s.menuItem}>
              {t.messages.reply}
            </MenuItem>
            <MenuItem id="replyAll" className={s.menuItem}>
              {t.messages.replyAll}
            </MenuItem>
            <MenuItem id="forward" className={s.menuItem}>
              {t.messages.forward}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
      {ai}
      <IconButton aria-label={t.messages.archive} icon={<IconArchive />} onPress={() => onArchive(entry)} />
      <IconButton aria-label={t.messages.delete} icon={<IconTrash />} onPress={() => onDelete(entry)} />
      <MenuTrigger>
        <IconButton aria-label={t.messages.more} icon={<IconMore />} />
        <Popover placement="bottom end" className={s.popover}>
          <Menu
            className={s.menu}
            onAction={(key) => {
              if (key === 'toggleRead') actions.setRead(detail.id, !detail.is_read);
            }}
          >
            <MenuItem id="toggleRead" className={s.menuItem}>
              {detail.is_read ? t.messages.markUnread : t.messages.markRead}
            </MenuItem>
          </Menu>
        </Popover>
      </MenuTrigger>
    </>
  );
}

function attachmentUrl(id: string, part: string): string {
  return buildPath(route('mail.getAttachment').path, { id, part });
}

function Message({ detail, ai, threadCount, ownAddresses, now }: Props & { detail: Detail; ai: ReactNode }) {
  const body = useBody(detail.id);
  const mark = accountMarks(useAccounts().data)?.get(detail.account_id);
  const reactions = useReactions(detail.id);
  const [chosenTheme, setTheme] = useState<BodyTheme | null>(null);
  const loaded = body.data ?? null;
  const theme: BodyTheme = chosenTheme ?? (loaded?.lightOnly ? 'light' : 'dark');
  const from = senderLabel({ name: detail.from_name, email: detail.from_email }, ownAddresses);
  const to = recipients([detail.to_addresses, detail.cc_addresses]);
  const meta = [to ? `${t.messages.to} ${to}` : '', threadCount > 1 ? t.messages.count(threadCount) : '']
    .filter(Boolean)
    .join(', ');
  const attachments = loaded?.attachments ?? [];

  let content: ReactNode;
  if (body.isError) {
    content = (
      <div className={s.bodyState}>
        <p role="alert" className={s.error}>
          {t.messages.bodyError}
        </p>
        <Button onPress={() => void body.refetch()}>{t.retry}</Button>
      </div>
    );
  } else if (!loaded) {
    content = (
      <div role="status" aria-label={t.loading} className={s.bodyState}>
        <Skeleton width="85%" />
        <Skeleton width="70%" />
        <Skeleton width="40%" />
      </div>
    );
  } else {
    content = <BodyFrame key={`${detail.id}:${theme}`} id={detail.id} theme={theme} />;
  }

  return (
    <article className={s.article}>
      <h2 className={s.subject}>
        <Marked text={detail.subject?.trim() || t.messages.noSubject} />
      </h2>
      <div className={s.sender}>
        <div aria-hidden="true" className={s.avatar}>
          {initial(from)}
        </div>
        <div className={s.who}>
          <span className={s.name}>{from}</span>
          {mark ? (
            <span className={s.metaLine}>
              {meta ? <span className={s.meta}>{meta}</span> : null}
              <AccountTag account={mark} />
            </span>
          ) : meta ? (
            <span className={s.meta}>{meta}</span>
          ) : null}
        </div>
        <time className={s.date} dateTime={detail.date ?? undefined} title={fullDate(detail.date)}>
          {readingDate(detail.date, now)}
        </time>
        <IconButton
          className={s.small}
          aria-label={t.messages.theme}
          aria-pressed={theme === 'light'}
          isDisabled={!loaded}
          icon={<IconContrast />}
          onPress={() => setTheme(theme === 'light' ? 'dark' : 'light')}
        />
        <ReactionPicker send={reactions.send} />
      </div>
      {attachments.length > 0 ? (
        <ul className={s.attachments} aria-label={t.messages.attachments}>
          {attachments.map((a) => (
            <li key={a.part} className={s.attachment}>
              <a className={s.chip} href={attachmentUrl(detail.id, a.part)} download={a.filename}>
                <span aria-hidden="true" className={s.ext}>
                  {extLabel(a.filename, a.type)}
                </span>
                {a.filename}
                {a.size > 0 ? <span className={s.size}>{fileSize(a.size)}</span> : null}
              </a>
            </li>
          ))}
          <li className={s.attachment}>
            <a
              className={s.downloadAll}
              href={buildPath(route('mail.getAttachmentsZip').path, { id: detail.id })}
              download
              aria-label={t.messages.downloadAll}
            >
              <IconDownload size="sm" />
            </a>
          </li>
        </ul>
      ) : null}
      {ai}
      <InvitationCard messageId={detail.id} />
      {content}
      <ReactionList state={reactions} own={ownAddresses} />
    </article>
  );
}
