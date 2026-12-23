// The one conversation of the assistant, whatever it is about, for this tab only: a reload forgets it (the saved
// history is the server's). Every context (a mail, an event, a draft, nothing) shares it, so that it is the same
// wherever the assistant is opened. Out of dock.ts, which the first screen loads.
import type { ChatMessage } from './chat.ts';
import { noteOpener, useAssistantDock } from './dock.ts';
import { clearFiles } from './files.tsx';

let conversation: ChatMessage[] = [];
/** The id of the saved (server side) conversation it is, so that coming back goes on with it. */
let savedId: string | null = null;

export function loadConversation(): ChatMessage[] {
  return conversation;
}

export function saveConversation(messages: ChatMessage[]): void {
  conversation = messages;
  if (messages.length === 0) savedId = null;
}

export function loadConversationId(): string | null {
  return savedId;
}

export function saveConversationId(id: string | null): void {
  savedId = id;
}

/** For the tests. */
export function resetDock(): void {
  conversation = [];
  savedId = null;
  clearFiles();
  noteOpener(null);
  useAssistantDock.setState({
    open: false,
    mode: 'read',
    mail: null,
    event: null,
    removed: null,
    compose: null,
  });
}
