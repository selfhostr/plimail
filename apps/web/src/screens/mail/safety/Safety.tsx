// The safety signs of an open message: who it is from (authentication, first contact, outside the domain,
// a borrowed name), whether it is encrypted or signed, where its links go, and which attachments are asked
// about before they download. Everything comes from the API's metadata and from a link's href and text;
// nothing reads or runs the body.
import { route } from '@plimail/client';
import { Badge, Button } from '@plimail/ui';
import { useQuery } from '@tanstack/react-query';
import { Fragment, type ReactNode } from 'react';
import {
  Dialog,
  DialogTrigger,
  Heading,
  Modal,
  ModalOverlay,
  Popover,
  Button as RacButton,
} from 'react-aria-components';
import { api, useAccounts, useMe } from '../../../app/api.ts';
import { t } from '../../../strings.ts';
import m from '../MailScreen.module.css';
import p from '../Popover.module.css';
import type { Risk } from './attachments.ts';
import {
  IconAlert,
  IconExternal,
  IconLock,
  IconNewSender,
  IconRelay,
  IconShieldAlert,
  IconShieldCheck,
  IconSignature,
} from './icons.tsx';
import type { LinkInfo, LinkReason } from './links.ts';
import type { MessageAuthentication, SafeMessageBody } from './routes.ts';
import s from './Safety.module.css';
import { scanReasons } from './ScanBadge.tsx';
import {
  authSummary,
  type Impersonation,
  impersonation,
  isExternal,
  type KnownPerson,
  nameKey,
  ownDomains,
  searchWord,
} from './sender.ts';
import { scanText } from './strings.ts';

const st = t.safety;

type Tone = 'neutral' | 'signal' | 'advisory' | 'warning';

export type Sign = { key: string; tone: Tone; icon: ReactNode; label: string; text: string };

type SenderInput = {
  fromName: string | null;
  fromEmail: string | null;
  body: Pick<SafeMessageBody, 'authentication' | 'firstContact' | 'pgp' | 'smime' | 'senderWarning'> | null;
  ownAddresses: ReadonlySet<string>;
};

/** The contacts whose name is the sender's: one search by its longest word, compared exactly here. */
function useNamesakes(fromName: string | null, enabled: boolean): KnownPerson[] {
  const word = fromName && nameKey(fromName).split(' ').length >= 2 ? searchWord(fromName) : null;
  const q = useQuery({
    queryKey: ['contacts.list', { q: word, limit: '100' }],
    queryFn: ({ signal }) =>
      api.call(route('contacts.list'), { query: { q: word ?? '', limit: '100' } }, { signal }),
    enabled: enabled && !!word,
    staleTime: 5 * 60_000,
  });
  return (q.data?.contacts ?? []).map((c) => ({
    name: c.display_name || [c.first_name, c.last_name].filter(Boolean).join(' '),
    emails: [c.primary_email ?? '', ...c.emails.map((e) => e.value)],
  }));
}

function domainOf(email: string | null): string {
  const at = email?.lastIndexOf('@') ?? -1;
  return email && at > 0
    ? email
        .slice(at + 1)
        .trim()
        .toLowerCase()
    : '';
}

/** The signs beside the sender, and the warning line under it when there is one. */
export function useSenderSafety({ fromName, fromEmail, body, ownAddresses }: SenderInput) {
  const own = !!fromEmail && ownAddresses.has(fromEmail.toLowerCase());
  const accounts = useAccounts();
  const me = useMe();
  const contacts = useNamesakes(fromName, !own);
  const signs: Sign[] = [];
  // Said for the user's own address too: it is the easiest one to write in a From.
  let notice: { tone: 'advisory' | 'warning'; text: string } | null = body?.senderWarning
    ? { tone: 'advisory', text: st.unconfirmed }
    : null;
  const domain = domainOf(fromEmail);

  if (!own) {
    const auth = authSummary(body?.authentication);
    if (auth === 'pass')
      signs.push({
        key: 'auth',
        tone: 'signal',
        icon: <IconShieldCheck />,
        label: st.verified,
        text: st.passText(domain),
      });
    if (auth === 'fail') {
      signs.push({
        key: 'auth',
        tone: 'warning',
        icon: <IconShieldAlert />,
        label: st.failed,
        text: st.failText(domain),
      });
      notice = { tone: 'warning', text: st.failText(domain) };
    }
    if (auth === 'relayed')
      signs.push({
        key: 'auth',
        tone: 'neutral',
        icon: <IconRelay />,
        label: st.relayed,
        text: st.relayedText(domain),
      });
    if (body?.firstContact === true)
      signs.push({
        key: 'first',
        tone: 'advisory',
        icon: <IconNewSender />,
        label: st.firstContact,
        text: st.firstContactText,
      });
    const names = [
      ...(accounts.data ?? []).flatMap((a) => [a.sender_name ?? '', ...a.aliases.map((al) => al.name)]),
      me.data?.user.displayName ?? '',
    ].filter(Boolean);
    const borrowed = impersonation(fromName, fromEmail, contacts, { names, addresses: ownAddresses });
    if (borrowed)
      notice = { tone: notice?.tone ?? 'advisory', text: borrowedText(borrowed, fromEmail ?? '') };
  }

  if (body?.pgp === 'encrypted' || body?.smime === 'encrypted')
    signs.push({
      key: 'encrypted',
      tone: 'neutral',
      icon: <IconLock />,
      label: st.encrypted,
      text: body.pgp === 'encrypted' ? st.pgpEncrypted : st.smimeEncrypted,
    });
  else if (body?.pgp === 'signed' || body?.smime === 'signed')
    signs.push({
      key: 'signed',
      tone: 'neutral',
      icon: <IconSignature />,
      label: st.signed,
      text: body.pgp === 'signed' ? st.pgpSigned : st.smimeSigned,
    });

  return { signs, notice, authentication: own ? null : (body?.authentication ?? null) };
}

function borrowedText(b: Impersonation, real: string): string {
  if (b.kind === 'addressInName') return st.addressInName(b.shown, real);
  if (b.kind === 'self') return st.selfName(b.name, real);
  return st.contactName(b.name, b.emails.join(', '), real);
}

/** The plates beside the sender's name; pressing them shows what each means. */
export function SenderSigns({
  signs,
  authentication,
}: {
  signs: Sign[];
  authentication: MessageAuthentication | null;
}) {
  if (signs.length === 0) return null;
  return (
    <DialogTrigger>
      <RacButton className={s.signs}>
        {/* The name is the visible words, with what they are about and commas for screen readers. */}
        <span className={s.srOnly}>{st.signsLabel}</span>
        {signs.map((x, i) => (
          <Fragment key={x.key}>
            {i > 0 ? <span className={s.srOnly}>, </span> : null}
            <Badge kind="plate" tone={x.tone} icon={x.icon}>
              {x.label}
            </Badge>
          </Fragment>
        ))}
      </RacButton>
      {/* In the main landmark, as the agenda's event popover: its dismiss buttons belong to the page. */}
      <Popover
        placement="bottom start"
        className={p.popover}
        style={{ maxWidth: 380 }}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Dialog className={s.details} aria-label={st.details}>
          {signs.map((x) => (
            <p key={x.key} className={s.line} data-tone={x.tone}>
              {x.icon}
              <span>{x.text}</span>
            </p>
          ))}
          {authentication ? <Verdicts auth={authentication} /> : null}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function Verdicts({ auth }: { auth: MessageAuthentication }) {
  const rows: [string, string | null][] = [
    ['SPF', auth.spf],
    ['DKIM', auth.dkim],
    ['DMARC', auth.dmarc],
    ['ARC', auth.arc],
  ];
  return (
    <>
      <dl className={s.verdicts}>
        {rows.map(([name, v]) => (
          <div key={name} style={{ display: 'contents' }}>
            <dt>{name}</dt>
            <dd>{v ? (st.verdict[v] ?? v) : st.noVerdict}</dd>
          </div>
        ))}
      </dl>
      <p className={s.by}>{st.authBy(auth.authservId)}</p>
    </>
  );
}

/** A warning about the sender, under its line. */
export function SenderNotice({ notice }: { notice: { tone: 'advisory' | 'warning'; text: string } | null }) {
  if (!notice) return null;
  return (
    <p className={s.notice} data-tone={notice.tone}>
      {notice.tone === 'warning' ? <IconShieldAlert /> : <IconAlert />}
      <span>{notice.text}</span>
    </p>
  );
}

/**
 * "Externe" beside the sender, as kMail: the sender's domain is none of the user's own. A tag, not a control;
 * its title says which domains are the user's.
 */
export function ExternalTag({
  fromEmail,
  ownAddresses,
}: {
  fromEmail: string | null;
  ownAddresses: ReadonlySet<string>;
}) {
  const domains = ownDomains(ownAddresses);
  if (!fromEmail || ownAddresses.has(fromEmail.toLowerCase()) || !isExternal(fromEmail, domains)) return null;
  return (
    <span className={s.external} title={st.externalText([...domains].join(', '))} data-external>
      {st.external}
    </span>
  );
}

// ── Links ───────────────────────────────────────────────────────────────────

/** Where the hovered or focused link goes: its real domain first, as the browser's status line. */
export function LinkStatus({ link }: { link: LinkInfo | null }) {
  if (!link) return null;
  const suspicious = link.reasons.length > 0;
  const rest = link.scheme === 'mailto' ? link.href.replace(/^mailto:/i, '') : link.href;
  return (
    <div className={s.status} data-suspicious={suspicious || undefined} aria-hidden="true">
      {suspicious ? <IconAlert /> : <IconExternal />}
      <span>{st.linkTo}</span>
      <span className={s.host}>
        {link.displayHost}
        {link.displayHost !== link.host ? ` (${link.host})` : ''}
      </span>
      {suspicious ? <span className={s.flag}>{st.linkWarning}</span> : null}
      <span className={s.rest}>{rest}</span>
    </div>
  );
}

function reasonText(reason: LinkReason, link: LinkInfo): string {
  switch (reason) {
    case 'mismatch':
      return st.mismatch(link.shownHost ?? '', link.displayHost);
    case 'lookalike':
      return st.lookalike(link.displayHost, link.host);
    case 'userinfo':
      return st.userinfo(link.displayHost);
    case 'ip':
      return st.ip(link.host);
  }
}

function Frame({ open, onCancel, children }: { open: boolean; onCancel: () => void; children: ReactNode }) {
  return (
    <ModalOverlay
      className={m.overlay}
      isOpen={open}
      isDismissable
      onOpenChange={(isOpen) => {
        if (!isOpen) onCancel();
      }}
    >
      <Modal className={m.modal} style={{ width: 'min(480px, calc(100vw - 32px))' }}>
        <Dialog role="alertdialog" className={m.dialog}>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** Asked before a link whose text or domain can fool someone opens. Cancel has the focus. */
export function LinkDialog({
  link,
  onCancel,
  onOpen,
}: {
  link: LinkInfo | null;
  onCancel: () => void;
  onOpen: (link: LinkInfo) => void;
}) {
  return (
    <Frame open={!!link} onCancel={onCancel}>
      {link ? (
        <>
          <Heading slot="title" className={m.dialogTitle}>
            {st.linkTitle}
          </Heading>
          <ul className={s.reasons}>
            {link.reasons.map((r) => (
              <li key={r} data-tone={r === 'mismatch' || r === 'lookalike' ? 'warning' : undefined}>
                <IconAlert />
                <span>{reasonText(r, link)}</span>
              </li>
            ))}
          </ul>
          <p className={s.urlLabel}>{st.destination}</p>
          <p className={s.url}>{link.href}</p>
          <div className={m.dialogActions}>
            <Button onPress={onCancel} autoFocus>
              {t.messages.cancel}
            </Button>
            <Button onPress={() => onOpen(link)}>{st.openAnyway}</Button>
          </div>
        </>
      ) : null}
    </Frame>
  );
}

// ── Attachments ─────────────────────────────────────────────────────────────

export type DownloadAsk =
  | { kind: 'file'; filename: string; name: string; risk: Risk; href: string }
  | { kind: 'zip'; names: string[]; href: string };

/** Asked before a risky attachment, or an archive holding one, downloads. Cancel has the focus. */
export function DownloadDialog({
  ask,
  onCancel,
  onConfirm,
}: {
  ask: DownloadAsk | null;
  onCancel: () => void;
  onConfirm: (ask: DownloadAsk) => void;
}) {
  return (
    <Frame open={!!ask} onCancel={onCancel}>
      {ask ? (
        <>
          <Heading slot="title" className={m.dialogTitle}>
            {ask.kind === 'zip' ? st.zipTitle : st.downloadTitle(ask.name)}
          </Heading>
          <ul className={s.reasons}>
            {ask.kind === 'zip' ? (
              <li data-tone="warning">
                <IconAlert />
                <span>{st.zipBody(ask.names.join(', '))}</span>
              </li>
            ) : (
              <>
                {ask.risk.reasons?.length ? (
                  <>
                    {scanReasons({ reasons: ask.risk.reasons }).map((said) => (
                      <li key={said} data-tone={ask.risk.level === 'block' ? 'warning' : undefined}>
                        <IconAlert />
                        <span>{said}</span>
                      </li>
                    ))}
                    <li>
                      <IconAlert />
                      <span>{scanText.advice}</span>
                    </li>
                  </>
                ) : (
                  <li data-tone={ask.risk.level === 'block' ? 'warning' : undefined}>
                    <IconAlert />
                    <span>{(ask.risk.level === 'block' ? st.block : st.warn)(ask.risk.ext ?? st.noExt)}</span>
                  </li>
                )}
                {ask.name !== ask.filename && !ask.risk.reasons?.includes('hiddenName') ? (
                  <li data-tone="warning">
                    <IconAlert />
                    <span>{st.disguised(ask.name)}</span>
                  </li>
                ) : null}
              </>
            )}
          </ul>
          <div className={m.dialogActions}>
            <Button onPress={onCancel} autoFocus>
              {t.messages.cancel}
            </Button>
            <Button onPress={() => onConfirm(ask)}>{st.downloadAnyway}</Button>
          </div>
        </>
      ) : null}
    </Frame>
  );
}
