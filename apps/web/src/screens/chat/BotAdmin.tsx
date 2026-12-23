// Settings > Administration > Bots, for the organisation's admins: create a bot (name and prefix), see its token once
// with a copy button and what to do with it, renew it, disable the bot, delete it after a confirmation.
import { ApiError } from '@plimail/client';
import { CHAT_BOT_NAME_MAX, CHAT_BOTS_PER_ORG } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { ConfirmDialog, ErrorText, Loading } from '../../settings/kit/Kit.tsx';
import b from './Bots.module.css';
import {
  type ChatBot,
  useBots,
  useCreateBot,
  useDeleteBot,
  useRenewBotToken,
  useSetBotEnabled,
} from './botsApi.ts';
import s from './Chat.module.css';
import { IconCopy } from './icons.tsx';
import { tb } from './moreStrings.ts';

const PREFIX = /^[!?.$%&+~;,=-]{1,2}$/;

/** What the server said, in words: its code when it has a text here, else the generic one. */
function failure(err: unknown): string {
  const code = err instanceof ApiError ? err.code : undefined;
  const known = tb.errors as Record<string, string>;
  return (code && known[code]) || tb.failed;
}

function Token(props: { name: string; token: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={s.created} role="status">
      <p className={s.createdText}>
        <strong>{tb.tokenTitle(props.name)}</strong> · {tb.tokenOnce}
      </p>
      <input className={b.secret} value={props.token} readOnly aria-label={tb.tokenSecret} />
      <p className={b.muted}>{tb.tokenUse}</p>
      <div className={s.rowActions}>
        <Button
          icon={<IconCopy />}
          onPress={() =>
            void navigator.clipboard?.writeText(props.token).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? tb.copied : tb.copy}
        </Button>
        <Button variant="primary" onPress={props.onDone}>
          {tb.done}
        </Button>
      </div>
    </div>
  );
}

function Creator(props: { onCreated: (name: string, token: string) => void; disabled: boolean }) {
  const create = useCreateBot();
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  const [error, setError] = useState<string | null>(null);
  const valid = name.trim() !== '' && PREFIX.test(prefix);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || create.isPending) return;
    try {
      const out = await create.mutateAsync({ name: name.trim(), prefix });
      props.onCreated(out.bot.name, out.token);
      setName('');
      setPrefix('');
      setError(null);
    } catch (err) {
      setError(failure(err));
    }
  }

  return (
    <form className={b.form} onSubmit={submit} aria-label={tb.newBot}>
      <h3 className={s.dialogTitle}>{tb.newBot}</h3>
      <label className={s.field}>
        {tb.name}
        <input
          className={s.input}
          value={name}
          maxLength={CHAT_BOT_NAME_MAX}
          placeholder={tb.namePlaceholder}
          disabled={props.disabled}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
      </label>
      <label className={s.field}>
        {tb.prefixField}
        <input
          className={`${s.input} ${b.prefixInput}`}
          value={prefix}
          maxLength={2}
          autoComplete="off"
          spellCheck={false}
          disabled={props.disabled}
          aria-describedby="bot-prefix-hint"
          aria-invalid={prefix !== '' && !PREFIX.test(prefix) ? true : undefined}
          onChange={(e) => {
            setPrefix(e.target.value);
            setError(null);
          }}
        />
        <span id="bot-prefix-hint" className={b.muted}>
          {tb.prefixHint}
        </span>
      </label>
      {error && (
        <p className={s.error} role="alert">
          {error}
        </p>
      )}
      <div className={s.rowActions}>
        <Button variant="primary" type="submit" isDisabled={!valid || create.isPending || props.disabled}>
          {create.isPending ? tb.creating : tb.create}
        </Button>
      </div>
    </form>
  );
}

type Asking = { kind: 'renew' | 'disable' | 'delete'; bot: ChatBot };

function Question({
  asking: { kind, bot },
  onToken,
  onClose,
}: {
  asking: Asking;
  onToken: (token: string) => void;
  onClose: () => void;
}) {
  const setEnabled = useSetBotEnabled();
  const renew = useRenewBotToken();
  const remove = useDeleteBot();
  const action = { renew, disable: setEnabled, delete: remove }[kind];
  const { title, text, label } = {
    renew: { title: tb.renewTitle, text: tb.renewText, label: tb.renewAction },
    disable: { title: tb.disableTitle, text: tb.disableText, label: tb.disable },
    delete: { title: tb.deleteTitle, text: tb.deleteText, label: tb.delete },
  }[kind];
  return (
    <ConfirmDialog
      open
      title={title(bot.name)}
      body={text}
      confirmLabel={label}
      pending={action.isPending}
      error={action.error ? failure(action.error) : null}
      onCancel={onClose}
      onConfirm={() => {
        if (kind === 'disable') setEnabled.mutate({ id: bot.id, enabled: false }, { onSuccess: onClose });
        else if (kind === 'delete') remove.mutate(bot.id, { onSuccess: onClose });
        else
          renew.mutate(bot.id, {
            onSuccess: (out) => {
              onToken(out.token);
              onClose();
            },
          });
      }}
    />
  );
}

export function BotAdmin() {
  const bots = useBots(true);
  const setEnabled = useSetBotEnabled();
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const list = bots.data?.bots ?? [];
  const full = list.length >= CHAT_BOTS_PER_ORG;
  if (bots.isPending) return <Loading />;

  return (
    <div className={b.admin}>
      {token && <Token name={token.name} token={token.token} onDone={() => setToken(null)} />}
      {bots.isError && <ErrorText>{tb.failed}</ErrorText>}
      {setEnabled.error && <ErrorText>{failure(setEnabled.error)}</ErrorText>}
      {bots.isSuccess && list.length === 0 && <p className={b.muted}>{tb.noBots}</p>}
      <ul className={b.list} aria-label={tb.manageTitle}>
        {list.map((bot) => (
          <li key={bot.id} className={b.botCard}>
            <div className={b.botHead}>
              <span className={b.botName}>{bot.name}</span>
              <code className={b.prefix} title={tb.prefix}>
                {bot.prefix}
              </code>
              <span className={b.state}>
                <span className={`${b.dot} ${bot.enabled && bot.online ? b.dotOn : ''}`} aria-hidden="true" />
                {!bot.enabled ? tb.disabledState : bot.online ? tb.online : tb.offline}
              </span>
            </div>
            <fieldset className={b.botActions} aria-label={tb.actionsOf(bot.name)}>
              <Button onPress={() => setAsking({ kind: 'renew', bot })}>{tb.renew}</Button>
              {bot.enabled ? (
                <Button onPress={() => setAsking({ kind: 'disable', bot })}>{tb.disable}</Button>
              ) : (
                <Button onPress={() => setEnabled.mutate({ id: bot.id, enabled: true })}>{tb.enable}</Button>
              )}
              <Button onPress={() => setAsking({ kind: 'delete', bot })}>{tb.delete}</Button>
            </fieldset>
          </li>
        ))}
      </ul>
      {full ? <p className={b.muted}>{tb.limit(CHAT_BOTS_PER_ORG)}</p> : null}
      <Creator disabled={full} onCreated={(name, value) => setToken({ name, token: value })} />
      {asking && (
        <Question
          asking={asking}
          onToken={(value) => setToken({ name: asking.bot.name, token: value })}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}
