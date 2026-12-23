// What the chat computes from the bots' commands: the completion of a command being typed in the bot channel, and
// whether a message is a known command (to say, elsewhere, that commands are typed in the bot channel). Pure,
// tested in botCommands.test.ts.
import type { ChatBot, ChatBotCommand } from '@plimail/contract';

export type CommandChoice = {
  bot: ChatBot;
  command: ChatBotCommand;
  /** The text that goes in the field: prefix and name. */
  text: string;
};

/** The first word of the text, and where it ends. */
function firstWord(text: string): string {
  return /^\S*/.exec(text)?.[0] ?? '';
}

/**
 * The commands to offer while the first word of the text is being typed (the caret is inside it). Typing a prefix,
 * or part of one that a longer prefix continues, lists the commands of its bot; what follows the prefix narrows
 * them by name. Only the bots that are enabled.
 */
export function completions(text: string, caret: number, bots: readonly ChatBot[]): CommandChoice[] {
  const word = firstWord(text);
  if (word === '' || caret > word.length) return [];
  const typed = text.slice(0, caret);
  const out: CommandChoice[] = [];
  for (const bot of bots) {
    if (!bot.enabled || bot.prefix === '') continue;
    let fragment: string | null = null;
    if (typed.startsWith(bot.prefix)) fragment = typed.slice(bot.prefix.length).toLowerCase();
    else if (bot.prefix.startsWith(typed)) fragment = '';
    if (fragment === null) continue;
    for (const command of bot.commands) {
      if (command.name.startsWith(fragment)) out.push({ bot, command, text: `${bot.prefix}${command.name}` });
    }
  }
  return out.slice(0, 8);
}

/** The text after a chosen command is complete, and where the caret goes: a space, ready for the arguments. */
export function applyCompletion(text: string, choice: CommandChoice): { text: string; caret: number } {
  const rest = text.slice(firstWord(text).length).replace(/^ /, '');
  const next = `${choice.text} ${rest}`;
  return { text: next, caret: choice.text.length + 1 };
}

/**
 * The command a message is: its first word is exactly the prefix of an enabled bot followed by one of its command
 * names, nothing looser (not a prefix alone, not a command of a disabled bot, not a word that only starts like one).
 */
export function knownCommand(text: string, bots: readonly ChatBot[]): CommandChoice | null {
  const word = firstWord(text.trimStart());
  if (word === '') return null;
  for (const bot of bots) {
    if (!bot.enabled || bot.prefix === '' || !word.startsWith(bot.prefix)) continue;
    const name = word.slice(bot.prefix.length);
    const command = bot.commands.find((c) => c.name === name);
    if (command) return { bot, command, text: word };
  }
  return null;
}

/** The text is a command, or the start of one: what is typed is for a bot, not for the people of the conversation. */
export const isForBot = (text: string, bots: readonly ChatBot[]): boolean => {
  const start = text.trimStart();
  return completions(start, firstWord(start).length, bots).length > 0;
};

/** A link of a bot's status is opened only when it is an https address. */
export function safeStatusUrl(url: string | null | undefined): string | null {
  if (!url?.startsWith('https://')) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}
