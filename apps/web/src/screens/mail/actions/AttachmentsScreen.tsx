// "Pièces jointes": every attachment of an account (or of all), by type, each with its mail one click away.
// `mail.listAttachments` is asked on #49; until the server has it the screen says so instead of an empty list.
import { ApiError } from '@plimail/client';
import { Button, EmptyState, Skeleton } from '@plimail/ui';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api, useAccounts } from '../../../app/api.ts';
import { t } from '../../../strings.ts';
import { AttachmentPreview } from '../AttachmentPreviewLazy.tsx';
import { type Attachment, attachmentUrl, previewKind } from '../attachmentFiles.ts';
import { FileIcon } from '../FileIcon.tsx';
import { fileSize, rowTime, senderLabel } from '../format.ts';
import { Notices } from '../Notices.tsx';
import x from './Attachments.module.css';
import { IconAttachment } from './icons.tsx';
import { attachmentsRoute } from './routes.ts';
import { xt } from './strings.ts';

const KINDS = ['all', 'image', 'pdf', 'document', 'sheet', 'archive', 'other'] as const;
type Kind = (typeof KINDS)[number];

const PAGE = 50;

/** The type a file belongs to, from its declared type and its name. */
export function kindOf(a: { type: string; filename: string }): Exclude<Kind, 'all'> {
  const type = a.type.split(';')[0]?.trim().toLowerCase() ?? '';
  const name = a.filename.toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
  if (/\.(xlsx?|ods|csv|tsv)$/.test(name) || /spreadsheet|ms-excel/.test(type)) return 'sheet';
  if (/\.(zip|gz|tgz|7z|rar|tar|bz2|xz)$/.test(name) || /zip|compressed|tar/.test(type)) return 'archive';
  if (/\.(docx?|odt|rtf|txt|md|pptx?|odp)$/.test(name) || /word|text\/|presentation|opendocument/.test(type))
    return 'document';
  return 'other';
}

function useAttachments(accountId: string, kind: Kind) {
  return useInfiniteQuery({
    queryKey: ['mail.listAttachments', { accountId, kind }],
    queryFn: ({ pageParam, signal }) =>
      api.call(
        attachmentsRoute,
        {
          query: {
            ...(accountId ? { accountId } : {}),
            ...(kind !== 'all' ? { kind } : {}),
            limit: String(PAGE),
            offset: String(pageParam),
          },
        },
        { signal },
      ),
    initialPageParam: 0,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.attachments.length, 0);
      return last.attachments.length > 0 && loaded < last.total ? loaded : undefined;
    },
  });
}

export function AttachmentsScreen() {
  const accounts = useAccounts();
  const [accountId, setAccountId] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [preview, setPreview] = useState<{ messageId: string; attachment: Attachment } | null>(null);
  const list = useAttachments(accountId, kind);
  const now = new Date();
  const items = (list.data?.pages ?? [])
    .flatMap((p) => p.attachments)
    // A server that ignores `kind` must not show every file under "Images".
    .filter((a) => kind === 'all' || kindOf(a) === kind);
  const own = new Set<string>();
  const unavailable = list.error instanceof ApiError && list.error.status === 404;

  return (
    <div className={x.screen}>
      <header className={x.head}>
        <h1 className={x.title}>{xt.attachments.title}</h1>
        <div className={x.spacer} />
        <select
          className={x.select}
          aria-label={xt.attachments.scope}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">{xt.attachments.allAccounts}</option>
          {(accounts.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
        <fieldset className={x.types}>
          <legend className="sr-only">{xt.attachments.type}</legend>
          {KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className={x.type}
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {xt.attachments.types[k]}
            </button>
          ))}
        </fieldset>
      </header>
      {list.isPending ? (
        <div role="status" aria-label={t.loading} className={x.list}>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className={x.row}>
              <Skeleton width={36} height={28} />
              <Skeleton width={i % 2 ? 220 : 300} />
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : list.isError ? (
        <div className={x.state}>
          <p role="alert">{unavailable ? xt.attachments.unavailable : xt.attachments.error}</p>
          {unavailable ? null : <Button onPress={() => void list.refetch()}>{t.retry}</Button>}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          level={2}
          icon={<IconAttachment size={22} />}
          title={xt.attachments.empty}
          description={xt.attachments.emptyHint}
        />
      ) : (
        <ul className={x.list} aria-label={xt.attachments.list}>
          {items.map((a) => {
            const open = previewKind(a) !== null;
            const from = senderLabel({ name: a.from_name, email: a.from_email }, own);
            return (
              <li key={`${a.messageId}:${a.part}`} className={x.row}>
                <span aria-hidden="true" className={x.ext}>
                  <FileIcon filename={a.filename} type={a.type} size={26} />
                </span>
                <span className={x.text}>
                  {open ? (
                    <button
                      type="button"
                      className={x.name}
                      aria-haspopup="dialog"
                      onClick={() =>
                        setPreview({
                          messageId: a.messageId,
                          attachment: { part: a.part, filename: a.filename, type: a.type, size: a.size },
                        })
                      }
                    >
                      {a.filename}
                    </button>
                  ) : (
                    <a className={x.name} href={attachmentUrl(a.messageId, a.part)} download={a.filename}>
                      {a.filename}
                    </a>
                  )}
                  <span className={x.sub}>
                    {[from, a.subject?.trim() || t.messages.noSubject].join(' · ')}
                  </span>
                </span>
                <span className={x.size}>{a.size > 0 ? fileSize(a.size) : ''}</span>
                <time className={x.date} dateTime={a.date ?? undefined}>
                  {rowTime(a.date, now)}
                </time>
                <span className={x.actions}>
                  <a
                    className={x.link}
                    href={attachmentUrl(a.messageId, a.part)}
                    download={a.filename}
                    aria-label={`${xt.attachments.download} ${a.filename}`}
                  >
                    {xt.attachments.download}
                  </a>
                  <Link
                    className={x.link}
                    to="/mail/$account/$folder"
                    params={{ account: a.accountId, folder: a.folder }}
                    search={{ m: a.messageId }}
                    aria-label={`${xt.attachments.openMail} : ${a.subject ?? a.filename}`}
                  >
                    {xt.attachments.openMail}
                  </Link>
                </span>
              </li>
            );
          })}
          {list.hasNextPage ? (
            <li className={x.more}>
              <Button isDisabled={list.isFetchingNextPage} onPress={() => void list.fetchNextPage()}>
                {list.isFetchingNextPage ? xt.attachments.loadingMore : xt.attachments.more}
              </Button>
            </li>
          ) : null}
        </ul>
      )}
      <AttachmentPreview
        messageId={preview?.messageId ?? ''}
        attachment={preview?.attachment ?? null}
        onClose={() => setPreview(null)}
      />
      <Notices />
    </div>
  );
}
