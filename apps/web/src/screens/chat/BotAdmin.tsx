// Administration of the bots, for the organisation's admins: create a bot (name and prefix), see its token once with
// a copy button and what to do with it, renew it, disable the bot, delete it after a confirmation. Loaded when it is
// opened.
import { ApiError } from '@plimail/client';
import { CHAT_BOT_NAME_MAX, CHAT_BOTS_PER_ORG } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { Heading } from 'react-aria-components';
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
import { ChatModal, ConfirmDialog } from './Dialogs.tsx';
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

type Asking = { kind: 'renew' | 'disable' | 'delete'; bot: ChatBot } | null;

export function BotAdmin(props: { onClose: () => void }) {
  const bots = useBots(true);
  const setEnabled = useSetBotEnabled();
  const renew = useRenewBotToken();
  const remove = useDeleteBot();
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);
  const [asking, setAsking] = useState<Asking>(null);
  const list = bots.data?.bots ?? [];
  const full = list.length >= CHAT_BOTS_PER_ORG;

  return (
    <ChatModal onClose={props.onClose} wide>
      <Heading slot="title" className={s.dialogTitle}>
        {tb.manageTitle}
      </Heading>
      <p className={b.muted}>{tb.manageIntro}</p>
      {token && <Token name={token.name} token={token.token} onDone={() => setToken(null)} />}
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
      <div className={s.actions}>
        <Button onPress={props.onClose}>{tb.close}</Button>
      </div>
      {asking?.kind === 'renew' && (
        <ConfirmDialog
          title={tb.renewTitle(asking.bot.name)}
          text={tb.renewText}
          action={tb.renewAction}
          failure={failure}
          onClose={() => setAsking(null)}
          onConfirm={async () => {
            const out = await renew.mutateAsync(asking.bot.id);
            setToken({ name: asking.bot.name, token: out.token });
          }}
        />
      )}
      {asking?.kind === 'disable' && (
        <ConfirmDialog
          title={tb.disableTitle(asking.bot.name)}
          text={tb.disableText}
          action={tb.disable}
          failure={failure}
          onClose={() => setAsking(null)}
          onConfirm={() => setEnabled.mutateAsync({ id: asking.bot.id, enabled: false })}
        />
      )}
      {asking?.kind === 'delete' && (
        <ConfirmDialog
          title={tb.deleteTitle(asking.bot.name)}
          text={tb.deleteText}
          action={tb.delete}
          failure={failure}
          onClose={() => setAsking(null)}
          onConfirm={() => remove.mutateAsync(asking.bot.id)}
        />
      )}
    </ChatModal>
  );
}
