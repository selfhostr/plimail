import { ApiError } from '@plimail/client';
import { useState } from 'react';
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components';
import type { Calendar } from '../../app/api.ts';
import d from './CalendarManage.module.css';
import { writeError } from './errors.ts';
import type { ShareT } from './localRoutes.ts';
import { tc } from './moreStrings.ts';
import { ScopeDialog } from './ScopeDialog.tsx';
import {
  useAddShare,
  useCreatePublicLink,
  useRemoveShare,
  useRevokePublicLink,
  useShares,
  useShareTargets,
  useUpdateShare,
} from './shareQueries.ts';

type Permission = 'read' | 'write';
const PERMISSIONS: { value: Permission; label: string }[] = [
  { value: 'read', label: tc.share.read },
  { value: 'write', label: tc.share.write },
];

function shareError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return tc.share.already;
    if (err.status === 403) return tc.share.notAllowed;
    if (err.status === 400) return tc.share.badAddress;
  }
  return writeError(err) || tc.share.failed;
}

const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Who an agenda is shared with (an account of the instance or an address), the right of each, and its public ICS link. */
export function ShareDialog({ calendar, close }: { calendar: Calendar; close: () => void }) {
  const name = calendar.displayName ?? calendar.name;
  const shares = useShares(calendar.id);
  const add = useAddShare(calendar.id);
  const update = useUpdateShare(calendar.id);
  const remove = useRemoveShare(calendar.id);
  const createLink = useCreatePublicLink(calendar.id);
  const revokeLink = useRevokePublicLink(calendar.id);
  const [who, setWho] = useState('');
  const [permission, setPermission] = useState<Permission>('read');
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const targets = useShareTargets(who);

  const run = async (job: Promise<unknown>, after?: () => void) => {
    setError(null);
    try {
      await job;
      after?.();
    } catch (err) {
      setError(shareError(err));
    }
  };

  const typed = who.trim();
  // The server answers only for a whole address (B5), so the match is the typed address itself: it is listed, with
  // the person's name, so that the one who shares can see who it is before adding.
  const suggestions = (targets.data?.users ?? []).filter(
    (u) => !(shares.data?.shares ?? []).some((s) => s.email === u.email),
  );
  const canAdd = ADDRESS.test(typed) && !add.isPending;
  const link = shares.data?.publicLink ?? null;

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setError(tc.share.failed);
    }
  };

  return (
    <>
      <ModalOverlay
        className={d.overlay}
        isOpen
        isDismissable
        onOpenChange={(open) => {
          if (!open) close();
        }}
        UNSTABLE_portalContainer={document.getElementById('main') ?? undefined}
      >
        <Modal className={`${d.modal} ${d.wide}`}>
          <Dialog aria-label={tc.share.title(name)} className={d.dialog}>
            <div className={d.form}>
              <Heading slot="title" className={d.title}>
                {tc.share.title(name)}
              </Heading>

              <section className={d.section} aria-label={tc.share.withPeople}>
                <h3 className={d.sectionTitle}>{tc.share.withPeople}</h3>
                {shares.isError ? (
                  <p role="alert" className={d.error}>
                    {tc.share.loadFailed}
                  </p>
                ) : (shares.data?.shares ?? []).length === 0 ? (
                  <p className={d.hint}>{shares.isPending ? '' : tc.share.nobody}</p>
                ) : (
                  <ul className={d.people}>
                    {(shares.data?.shares ?? []).map((s) => (
                      <PersonRow
                        key={s.id}
                        share={s}
                        onPermission={(p) => void run(update.mutateAsync({ shareId: s.id, permission: p }))}
                        onGive={() =>
                          void run(
                            update.mutateAsync({
                              shareId: s.id,
                              permission: s.permission,
                              toNewHolder: true,
                            }),
                          )
                        }
                        onRemove={() => void run(remove.mutateAsync(s.id))}
                      />
                    ))}
                  </ul>
                )}
              </section>

              <form
                className={d.addRow}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (canAdd) void run(add.mutateAsync({ email: typed, permission }), () => setWho(''));
                }}
              >
                <label className={d.field}>
                  <span>{tc.share.add}</span>
                  <input
                    className={d.input}
                    type="text"
                    inputMode="email"
                    autoComplete="off"
                    placeholder={tc.share.addHint}
                    value={who}
                    onChange={(e) => setWho(e.currentTarget.value)}
                  />
                </label>
                <label className={d.field}>
                  <span>{tc.share.permission}</span>
                  <select
                    className={d.input}
                    value={permission}
                    onChange={(e) => setPermission(e.currentTarget.value as Permission)}
                  >
                    {PERMISSIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
                <AriaButton type="submit" className={d.primary} isDisabled={!canAdd}>
                  {tc.share.send}
                </AriaButton>
              </form>
              {suggestions.length > 0 && (
                <ul className={d.suggestions} aria-label={tc.share.suggestions}>
                  {suggestions.map((u) => (
                    <li key={u.email}>
                      <AriaButton className={d.suggestion} onPress={() => setWho(u.email)}>
                        <span>{u.name ?? u.email}</span>
                        {u.name && <span className={d.muted}>{u.email}</span>}
                      </AriaButton>
                    </li>
                  ))}
                </ul>
              )}

              <section className={d.section} aria-label={tc.share.link}>
                <h3 className={d.sectionTitle}>{tc.share.link}</h3>
                {link ? (
                  <>
                    <p className={d.hint}>{tc.share.linkText}</p>
                    <div className={d.linkRow}>
                      <input
                        className={d.input}
                        readOnly
                        aria-label={tc.share.linkField}
                        value={link.url}
                        onFocus={(e) => e.currentTarget.select()}
                      />
                      <AriaButton className={d.button} onPress={() => void copy()}>
                        {copied ? tc.share.linkCopied : tc.share.linkCopy}
                      </AriaButton>
                      <AriaButton className={d.danger} onPress={() => setRevoking(true)}>
                        {tc.share.linkRevoke}
                      </AriaButton>
                    </div>
                  </>
                ) : (
                  <>
                    <p className={d.hint}>{tc.share.linkNone}</p>
                    <div className={d.linkRow}>
                      <AriaButton
                        className={d.button}
                        isDisabled={createLink.isPending || shares.isError}
                        onPress={() => void run(createLink.mutateAsync(), () => setCopied(false))}
                      >
                        {tc.share.linkCreate}
                      </AriaButton>
                    </div>
                  </>
                )}
              </section>

              {error && (
                <p role="alert" className={d.error}>
                  {error}
                </p>
              )}
              <div className={d.buttons}>
                <AriaButton className={d.button} onPress={close}>
                  {tc.share.close}
                </AriaButton>
              </div>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
      {revoking && (
        <ScopeDialog
          title={tc.share.linkRevoke}
          text={tc.share.linkRevokeText}
          busy={revokeLink.isPending}
          choices={[{ key: 'revoke', label: tc.share.linkRevokeConfirm, danger: true }]}
          onCancel={() => setRevoking(false)}
          onChoose={() => void run(revokeLink.mutateAsync(), () => setRevoking(false))}
        />
      )}
    </>
  );
}

function PersonRow(props: {
  share: ShareT;
  onPermission: (p: Permission) => void;
  /** The calendar is for whoever proved the address since. */
  onGive: () => void;
  onRemove: () => void;
}) {
  const { share: s } = props;
  const label = s.name ?? s.email;
  return (
    <li className={d.person}>
      <span className={d.personName}>
        <span>{label}</span>
        <span className={d.muted}>
          {s.name ? `${s.email}, ` : ''}
          {s.kind === 'user' ? tc.share.instanceUser : tc.share.byMail}
          {s.status === 'pending' ? `, ${tc.share.pending}` : ''}
        </span>
        {s.newHolder && (
          <span className={d.muted}>
            {tc.share.alsoProven(s.newHolder.name ?? tc.share.someoneElse)}{' '}
            <AriaButton className={d.mini} onPress={props.onGive}>
              {tc.share.giveToThem}
            </AriaButton>
          </span>
        )}
      </span>
      <select
        className={d.smallSelect}
        aria-label={tc.share.permissionOf(label)}
        value={s.permission}
        onChange={(e) => props.onPermission(e.currentTarget.value as Permission)}
      >
        {PERMISSIONS.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </select>
      <AriaButton className={d.more} aria-label={tc.share.remove(label)} onPress={props.onRemove}>
        <svg
          viewBox="0 0 24 24"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </AriaButton>
    </li>
  );
}
