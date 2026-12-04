// The dialogs and print sheets of the extra actions; ExtraHost loads each the first time it opens.
import { buildPath, route } from '@plimail/client';
import { Button, IconButton, IconClose } from '@plimail/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import {
  createContext,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Dialog, Heading, Menu, MenuItem, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import { useAccounts, useFolders } from '../../../app/api.ts';
import { folderRole } from '../../../shell/folders.ts';
import { t } from '../../../strings.ts';
import { openCompose } from '../../compose/store.ts';
import { tc } from '../../compose/strings.ts';
import { ConfirmDialog, Frame } from '../Dialogs.tsx';
import { fullDate } from '../format.ts';
import type { Entry } from '../items.ts';
import s from '../MailScreen.module.css';
import { notify } from '../Notices.tsx';
import p from '../Popover.module.css';
import pv from '../Preview.module.css';
import { printConversation, printMail } from '../print/printMail.ts';
import { useBody, useMailActions, useMessage, usePreferences, useThread } from '../queries.ts';
import { CATEGORY_IDS, categoryColor, categoryOf } from './categories.ts';
import x from './Extra.module.css';
import { MenuIcon, type MenuIconName } from './MenuIcon.tsx';
import { bareSubject, listHost, type RuleSeedCondition, setRuleSeed } from './ruleSeed.ts';
import { xt } from './strings.ts';
import type { Target } from './target.ts';
import { type ExtraActions, useExtraActions } from './useExtraActions.ts';

/** Which of the mail's traits the new rule matches on: the sender by default, the subject and the list on request. */
export function RuleDialog({
  target,
  onCancel,
  onCreate,
}: {
  target: Target;
  onCancel: () => void;
  onCreate: (conditions: RuleSeedCondition[]) => void;
}) {
  const host = listHost(target.listUnsubscribe);
  const subject = bareSubject(target.subject ?? '');
  const options: { id: string; label: string; value: string; condition: RuleSeedCondition }[] = [];
  if (target.fromEmail) {
    options.push({
      id: 'from',
      label: xt.ruleFrom,
      value: target.fromEmail,
      condition: { field: 'from', operator: 'contains', value: target.fromEmail, headerName: '' },
    });
  }
  if (subject) {
    options.push({
      id: 'subject',
      label: xt.ruleSubject,
      value: subject,
      condition: { field: 'subject', operator: 'contains', value: subject, headerName: '' },
    });
  }
  if (host) {
    options.push({
      id: 'list',
      label: xt.ruleList,
      value: host,
      condition: { field: 'header', operator: 'contains', value: host, headerName: 'List-Unsubscribe' },
    });
  }
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(options.slice(0, 1).map((o) => o.id)),
  );
  const chosen = options.filter((o) => picked.has(o.id));
  return (
    <Frame open onCancel={onCancel} role="dialog">
      <Heading slot="title" className={s.dialogTitle}>
        {xt.ruleTitle}
      </Heading>
      <p className={s.dialogText}>{xt.ruleBody}</p>
      <fieldset className={x.checks}>
        <legend className="sr-only">{xt.ruleTitle}</legend>
        {options.map((o) => (
          <label key={o.id} className={x.check}>
            <input
              type="checkbox"
              checked={picked.has(o.id)}
              onChange={(e) =>
                setPicked((set) => {
                  const next = new Set(set);
                  if (e.target.checked) next.add(o.id);
                  else next.delete(o.id);
                  return next;
                })
              }
            />
            <span>
              {o.label}
              <span className={x.checkValue}>{o.value}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className={s.dialogActions}>
        <Button onPress={onCancel}>{t.messages.cancel}</Button>
        <Button
          variant="primary"
          isDisabled={chosen.length === 0}
          onPress={() => onCreate(chosen.map((o) => o.condition))}
        >
          {xt.ruleCreate}
        </Button>
      </div>
    </Frame>
  );
}

const SOURCE_LIMIT = 512 * 1024;

/** The raw message (`mail.getRawMessage`) as text, cut at 512 Ko: an attachment would make it endless. */
async function fetchSource(id: string, signal: AbortSignal): Promise<{ text: string; truncated: boolean }> {
  const res = await fetch(buildPath(route('mail.getRawMessage').path, { id }), {
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok) throw new Error(String(res.status));
  const reader = res.body?.getReader();
  if (!reader) return { text: await res.text(), truncated: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
    if (size >= SOURCE_LIMIT) {
      truncated = true;
      await reader.cancel();
      break;
    }
  }
  const bytes = new Uint8Array(Math.min(size, SOURCE_LIMIT));
  let at = 0;
  for (const c of chunks) {
    const room = bytes.length - at;
    bytes.set(c.length > room ? c.subarray(0, room) : c, at);
    at += Math.min(c.length, room);
  }
  return { text: new TextDecoder('utf-8').decode(bytes), truncated };
}

export function SourceDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const source = useQuery({
    queryKey: ['mail.getRawMessage', { id }],
    queryFn: ({ signal }) => fetchSource(id, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return (
    <Frame open onCancel={onClose} role="dialog">
      <div className={pv.dialog} style={{ minWidth: 'min(960px, 80vw)', maxHeight: '80vh' }}>
        <header className={pv.head}>
          <Heading slot="title" className={pv.title}>
            {xt.sourceView.title}
          </Heading>
          <IconButton aria-label={t.messages.dismiss} icon={<IconClose />} onPress={onClose} />
        </header>
        {source.isError ? (
          <div className={pv.note}>
            <p role="alert" className={pv.noteError}>
              {xt.sourceView.error}
            </p>
            <Button onPress={() => void source.refetch()}>{t.retry}</Button>
          </div>
        ) : !source.data ? (
          <p role="status" className={pv.note}>
            {xt.sourceView.loading}
          </p>
        ) : (
          <>
            {/* biome-ignore lint/a11y/noNoninteractiveTabindex: the block scrolls, so the keyboard must reach it */}
            <section className={x.source} tabIndex={0} aria-label={xt.sourceView.title}>
              <pre className={x.sourcePre}>{source.data.text}</pre>
            </section>
            {source.data.truncated ? (
              <p className={x.sourceNote}>{xt.sourceView.truncated(SOURCE_LIMIT / 1024)}</p>
            ) : null}
          </>
        )}
      </div>
    </Frame>
  );
}

/**
 * Print: the message alone (its headers, then its sanitized body) on A4, through a hidden frame built in
 * print/printMail.ts. The interface is not printed.
 */
const nameList = (a: { name: string; email: string }[] | null) =>
  (a ?? []).map((r) => (r.name ? `${r.name} <${r.email}>` : r.email)).join(', ');

/** Prints every message of a conversation, oldest first, on the A4 sheet of a single message. */
export function ThreadPrintSheet({ threadId, onDone }: { threadId: string; onDone: () => void }) {
  const thread = useThread(threadId, false);
  const started = useRef(false);
  useEffect(() => {
    if (thread.isError) {
      notify(xt.errors.print);
      onDone();
    }
  }, [thread.isError, onDone]);
  useEffect(() => {
    const list = thread.data?.messages;
    if (!list || list.length === 0 || started.current) return;
    started.current = true;
    const ordered = [...list].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    printConversation(
      ordered[0]?.subject?.trim() || t.messages.noSubject,
      {
        from: xt.printFrom,
        to: xt.printTo,
        cc: xt.printCc,
        date: xt.printDate,
        attachments: xt.printAttachments,
      },
      ordered.map((m) => ({
        id: m.id,
        header: {
          subject: m.subject?.trim() || t.messages.noSubject,
          from: m.from_name ? `${m.from_name} <${m.from_email}>` : (m.from_email ?? ''),
          to: nameList(m.to_addresses),
          cc: nameList(m.cc_addresses),
          date: fullDate(m.date) ?? '',
          attachments: [],
        },
      })),
    )
      .catch(() => notify(xt.errors.print))
      .finally(onDone);
  }, [thread.data, onDone]);
  return null;
}

export function PrintSheet({ id, onDone }: { id: string; onDone: () => void }) {
  const message = useMessage(id);
  const body = useBody(id);
  const started = useRef(false);
  const m = message.data?.id === id ? message.data : undefined;

  useEffect(() => {
    if (message.isError || body.isError) {
      notify(xt.errors.print);
      onDone();
    }
  }, [message.isError, body.isError, onDone]);

  useEffect(() => {
    if (!m || !body.data || started.current) return;
    started.current = true;
    const list = (a: { name: string; email: string }[] | null) =>
      (a ?? []).map((r) => (r.name ? `${r.name} <${r.email}>` : r.email)).join(', ');
    printMail(
      id,
      {
        subject: m.subject?.trim() || t.messages.noSubject,
        from: m.from_name ? `${m.from_name} <${m.from_email}>` : (m.from_email ?? ''),
        to: list(m.to_addresses),
        cc: list(m.cc_addresses),
        date: fullDate(m.date) ?? '',
        attachments: (body.data.attachments ?? []).map((a) => a.filename),
      },
      {
        from: xt.printFrom,
        to: xt.printTo,
        cc: xt.printCc,
        date: xt.printDate,
        attachments: xt.printAttachments,
      },
    )
      .catch(() => notify(xt.errors.print))
      .finally(onDone);
  }, [id, m, body.data, onDone]);

  return null;
}
