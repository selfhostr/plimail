// The incoming webhooks of a team, folded in its settings dialog: add one (its secret address is shown once, with a copy
// button), see when each was last used, revoke one after a confirmation.
import { Button } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { formatDate } from '../../i18n/core.ts';
import { useCreateWebhook, useRevokeWebhook, useWebhooks } from './api.ts';
import s from './Chat.module.css';
import { ConfirmDialog } from './Dialogs.tsx';
import { failureText } from './failure.ts';
import { IconCopy } from './icons.tsx';
import { tc } from './strings.ts';

const when = (iso: string) =>
  formatDate(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function Webhooks({ conversationId }: { conversationId: string }) {
  const [shown, setShown] = useState(false);
  const hooks = useWebhooks(conversationId, shown);
  const create = useCreateWebhook(conversationId);
  const revoke = useRevokeWebhook(conversationId);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [created, setCreated] = useState<{ name: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; name: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    try {
      const out = await create.mutateAsync(name.trim());
      setCreated({ name: out.webhook.name, url: out.url });
      setCopied(false);
      setAdding(false);
      setName('');
    } catch (err) {
      setError(failureText(err, tc.saveFailed));
    }
  }

  return (
    <details className={s.settingsSection} onToggle={(e) => setShown(e.currentTarget.open)}>
      <summary className={s.foldSummary}>{tc.webhooks}</summary>
      <p className={s.hint}>{tc.webhooksHint}</p>
      {created && (
        <div className={s.created} role="status">
          <p className={s.createdText}>
            <strong>{created.name}</strong> · {tc.webhookCreated}
          </p>
          <code className={s.url}>{created.url}</code>
          <div className={s.rowActions}>
            <Button
              icon={<IconCopy />}
              onPress={() =>
                void navigator.clipboard?.writeText(created.url).then(
                  () => setCopied(true),
                  () => setCopied(false),
                )
              }
            >
              {copied ? tc.copied : tc.copy}
            </Button>
            <Button onPress={() => setCreated(null)}>{tc.done}</Button>
          </div>
        </div>
      )}
      <ul className={s.hookList}>
        {hooks.data?.webhooks.map((h) => (
          <li key={h.id} className={s.hookRow}>
            <div className={s.hookText}>
              <span className={s.memberName}>{h.name}</span>
              <span className={s.pickUser}>
                {tc.lastUsed(h.lastUsedAt ? when(h.lastUsedAt) : null)} · {tc.createdBy(h.createdBy)}
              </span>
            </div>
            <button
              type="button"
              className={s.linkButton}
              aria-label={`${tc.revoke} ${h.name}`}
              onClick={() => setRevoking({ id: h.id, name: h.name })}
            >
              {tc.revoke}
            </button>
          </li>
        ))}
        {hooks.data?.webhooks.length === 0 && <li className={s.navEmpty}>{tc.noWebhooks}</li>}
      </ul>
      {adding ? (
        <form className={s.hookForm} onSubmit={submit}>
          <label className={s.field}>
            {tc.webhookName}
            <input
              className={s.input}
              value={name}
              maxLength={80}
              placeholder={tc.webhookNamePlaceholder}
              // biome-ignore lint/a11y/noAutofocus: the field the button just opened
              autoFocus
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
            />
          </label>
          {error && <p className={s.error}>{error}</p>}
          <div className={s.rowActions}>
            <Button onPress={() => setAdding(false)}>{tc.cancel}</Button>
            <Button variant="primary" type="submit" isDisabled={!name.trim() || create.isPending}>
              {tc.create}
            </Button>
          </div>
        </form>
      ) : (
        <Button onPress={() => setAdding(true)}>{tc.addWebhook}</Button>
      )}
      {revoking && (
        <ConfirmDialog
          title={tc.revoke}
          text={tc.revokeConfirm(revoking.name)}
          action={tc.revoke}
          onClose={() => setRevoking(null)}
          onConfirm={() => revoke.mutateAsync(revoking.id)}
        />
      )}
    </details>
  );
}
