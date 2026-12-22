// The help of the bot channel: every bot of the organisation with its prefix and its commands (usage and
// description). Loaded when it is opened.
import { Button } from '@plimail/ui';
import { Heading } from 'react-aria-components';
import b from './Bots.module.css';
import type { ChatBot } from './botsApi.ts';
import s from './Chat.module.css';
import { ChatModal } from './Dialogs.tsx';
import { tb } from './moreStrings.ts';

export function BotHelp(props: {
  bots: readonly ChatBot[];
  isAdmin: boolean;
  onManage: () => void;
  onClose: () => void;
}) {
  return (
    <ChatModal onClose={props.onClose} wide>
      <Heading slot="title" className={s.dialogTitle}>
        {tb.helpTitle}
      </Heading>
      <p className={b.muted}>{tb.helpIntro}</p>
      {props.bots.length === 0 ? (
        <p className={b.muted}>{tb.helpNone}</p>
      ) : (
        <ul className={b.list} aria-label={tb.helpTitle}>
          {props.bots.map((bot) => (
            <li key={bot.id} className={b.botCard}>
              <div className={b.botHead}>
                <h3 className={s.dialogTitle}>{bot.name}</h3>
                <code className={b.prefix} title={tb.prefix}>
                  {bot.prefix}
                </code>
                <span className={b.state}>
                  <span
                    className={`${b.dot} ${bot.enabled && bot.online ? b.dotOn : ''}`}
                    aria-hidden="true"
                  />
                  {!bot.enabled ? tb.disabledState : bot.online ? tb.online : tb.offline}
                </span>
              </div>
              {bot.commands.length === 0 ? (
                <p className={b.muted}>{tb.helpNoCommands}</p>
              ) : (
                <ul className={b.commandList} aria-label={`${tb.commands}, ${bot.name}`}>
                  {bot.commands.map((c) => (
                    <li key={c.name} className={b.commandRow}>
                      <code className={b.commandName}>
                        {bot.prefix}
                        {c.name}
                      </code>
                      {c.usage && <code className={b.commandUsage}>{c.usage}</code>}
                      <span className={b.muted}>{c.description}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {!props.isAdmin && <p className={b.muted}>{tb.helpAdmin}</p>}
      <div className={s.actions}>
        {props.isAdmin && <Button onPress={props.onManage}>{tb.manage}</Button>}
        <Button variant="primary" onPress={props.onClose}>
          {tb.close}
        </Button>
      </div>
    </ChatModal>
  );
}
