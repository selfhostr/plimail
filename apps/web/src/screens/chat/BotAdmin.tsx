// Settings > Administration > Bots, for the organisation's admins: create a bot (name and prefix), see its token once
// with a copy button and what to do with it, renew it, disable the bot, delete it after a confirmation.
import { ApiError } from '@plimail/client';
import { CHAT_BOT_NAME_MAX, CHAT_BOTS_PER_ORG } from '@plimail/contract';
import { useState } from 'react';
import { adx } from '../../admin/extra.ts';
import {
  ConfirmDialog,
  Empty,
  ErrorText,
  Field,
  FormDialog,
  Grid,
  Group,
  List,
  Loading,
  PrimaryButton,
  Row,
  RowMenu,
  Status,
  TextButton,
} from '../../settings/kit/Kit.tsx';
import b from './Bots.module.css';
import {
  type ChatBot,
  useBots,
  useCreateBot,
  useDeleteBot,
  useRenewBotToken,
  useSetBotEnabled,
} from './botsApi.ts';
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
    <Group title={tb.tokenTitle(props.name)} info={tb.tokenUse} wide>
      <div role="status" className={b.token}>
        <p className={b.muted}>{tb.tokenOnce}</p>
        <input className={b.secret} value={props.token} readOnly aria-label={tb.tokenSecret} />
        <div className={b.tokenActions}>
          <TextButton
            onPress={() =>
              void navigator.clipboard?.writeText(props.token).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? tb.copied : tb.copy}
          </TextButton>
          <PrimaryButton onPress={props.onDone}>{tb.done}</PrimaryButton>
        </div>
      </div>
    </Group>
  );
}

function Creator(props: { onCreated: (name: string, token: string) => void; onClose: () => void }) {
  const create = useCreateBot();
  const [name, setName] = useState('');
  const [prefix, setPrefix] = useState('');
  return (
    <FormDialog
      open
      title={tb.newBot}
      submitLabel={create.isPending ? tb.creating : tb.create}
      pending={create.isPending}
      canSubmit={name.trim() !== '' && PREFIX.test(prefix)}
      error={create.error ? failure(create.error) : null}
      onClose={props.onClose}
      onSubmit={() =>
        create.mutate(
          { name: name.trim(), prefix },
          {
            onSuccess: (out) => {
              props.onCreated(out.bot.name, out.token);
              props.onClose();
            },
          },
        )
      }
    >
      <Field
        label={tb.name}
        value={name}
        autoFocus
        onChange={(v) => {
          setName(v.slice(0, CHAT_BOT_NAME_MAX));
          create.reset();
        }}
      />
      <Field
        label={tb.prefixField}
        hint={tb.prefixHint}
        value={prefix}
        autoComplete="off"
        onChange={(v) => {
          setPrefix(v.slice(0, 2));
          create.reset();
        }}
      />
    </FormDialog>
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
  const [creating, setCreating] = useState(false);
  const list = bots.data?.bots ?? [];
  const full = list.length >= CHAT_BOTS_PER_ORG;
  if (bots.isPending) return <Loading />;

  return (
    <Grid>
      {token && <Token name={token.name} token={token.token} onDone={() => setToken(null)} />}
      <Group
        title={tb.manageTitle}
        info={adx.bots}
        hint={full ? tb.limit(CHAT_BOTS_PER_ORG) : undefined}
        action={
          <TextButton isDisabled={full || !bots.isSuccess} onPress={() => setCreating(true)}>
            {tb.newBot}
          </TextButton>
        }
        wide
      >
        {setEnabled.error && <ErrorText>{failure(setEnabled.error)}</ErrorText>}
        {bots.isError ? (
          <ErrorText>{tb.failed}</ErrorText>
        ) : list.length === 0 ? (
          <Empty>{tb.noBots}</Empty>
        ) : (
          <List label={tb.manageTitle}>
            {list.map((bot) => (
              <li key={bot.id}>
                <Row
                  label={
                    <>
                      {bot.name}{' '}
                      <code className={b.prefix} title={tb.prefix}>
                        {bot.prefix}
                      </code>
                    </>
                  }
                >
                  <Status tone={bot.enabled && bot.online ? 'ok' : 'muted'} text>
                    {!bot.enabled ? tb.disabledState : bot.online ? tb.online : tb.offline}
                  </Status>
                  <RowMenu
                    label={tb.actionsOf(bot.name)}
                    actions={[
                      { id: 'renew', label: tb.renew, onAction: () => setAsking({ kind: 'renew', bot }) },
                      bot.enabled
                        ? {
                            id: 'disable',
                            label: tb.disable,
                            onAction: () => setAsking({ kind: 'disable', bot }),
                          }
                        : {
                            id: 'enable',
                            label: tb.enable,
                            onAction: () => setEnabled.mutate({ id: bot.id, enabled: true }),
                          },
                      {
                        id: 'delete',
                        label: tb.delete,
                        danger: true,
                        onAction: () => setAsking({ kind: 'delete', bot }),
                      },
                    ]}
                  />
                </Row>
              </li>
            ))}
          </List>
        )}
      </Group>
      {creating && (
        <Creator
          onCreated={(name, value) => setToken({ name, token: value })}
          onClose={() => setCreating(false)}
        />
      )}
      {asking && (
        <Question
          asking={asking}
          onToken={(value) => setToken({ name: asking.bot.name, token: value })}
          onClose={() => setAsking(null)}
        />
      )}
    </Grid>
  );
}
