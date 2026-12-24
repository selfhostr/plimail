// The AI assistant (specs/api/ai.md): per-user settings, the instance's account an admin sets for everyone,
// and the routes that run. Off unless the instance offers an account (its own, or the providers a user may
// connect their own account to) and the user turns it on; until then nothing is sent anywhere. Shape asked for by the frontend on issue #49 (`noe/web-ai`), with the deviations listed
// in the spec.
//
// `ai.run` answers in two ways. With `Accept: text/event-stream` and a text action, a stream of `delta`
// events then exactly one `result` (or one `error`) event. Otherwise, and always for `tasks` and `event`,
// one `AiResult` as JSON. Errors that happen before the first byte are JSON in both cases.
import { z } from 'zod';
import { BinaryBody } from '../common.ts';
import { defineRoutes, ErrorBody } from '../route.ts';
import { UploadHeaders } from './mail-send.ts';

/** The error codes the assistant answers with. Anything else is shown as a generic failure. */
export const AiErrorCode = z.enum([
  /** The user has not turned the assistant on (or the instance offers none): nothing was sent anywhere. */
  'ai_disabled',
  /** Turned on, but the provider needs a key, an address or a model the user has not given. */
  'ai_not_configured',
  /** The provider's or the instance's quota is used up. */
  'ai_quota',
  /** The provider did not answer (DNS, timeout, connection refused, address refused by the guard). */
  'ai_unreachable',
  /** The provider answered with an error (key refused, model unknown) or with something unusable. */
  'ai_provider_error',
]);
export type AiErrorCode = z.infer<typeof AiErrorCode>;

/** A 4xx or 5xx of the assistant routes: `code` is an `AiErrorCode` or one of the 400 codes. */
export const AiError = ErrorBody.extend({
  code: z.string().optional(),
  /** Seconds, with `ai_quota`; null when unknown. */
  retryAfter: z.number().int().nullable().optional(),
});

const coded = <C extends AiErrorCode>(code: C) => ErrorBody.extend({ code: z.literal(code) });

export const AiDisabledError = coded('ai_disabled');
export const AiNotConfiguredError = coded('ai_not_configured');
export const AiQuotaError = ErrorBody.extend({
  code: z.literal('ai_quota'),
  retryAfter: z.number().int().nonnegative().nullable(),
  /** Of the daily limit: seconds until the person may ask again, also when it is hours (`retryAfter` is then null). */
  resetAfter: z.number().int().nonnegative().optional(),
});
export const AiUpstreamError = ErrorBody.extend({ code: z.enum(['ai_unreachable', 'ai_provider_error']) });

export const AiProvider = z.object({
  /** `ollama`, `openai-compatible`, `mistral` or `anthropic`. */
  id: z.string(),
  label: z.string(),
  /** Hosted by the operator (an Ollama next to the instance, say): mail does not leave the operator. */
  local: z.boolean(),
  needsKey: z.boolean(),
  needsBaseUrl: z.boolean(),
  /** The model used when the user leaves `model` empty; null when the user must name one. */
  defaultModel: z.string().nullable(),
});
export type AiProvider = z.infer<typeof AiProvider>;

/** The instance's account as a user sees it: who gets the text and the model, never its key or address. */
export const AiInstanceAccount = z.object({
  provider: z.string(),
  /** Who gets the text: the vendor, or the host of a compatible service (`openrouter.ai`). */
  label: z.string(),
  /** Imposed by the admin: a user cannot change it. */
  model: z.string(),
  local: z.boolean(),
});
export type AiInstanceAccount = z.infer<typeof AiInstanceAccount>;

export const AiSettings = z.object({
  enabled: z.boolean(),
  /**
   * The account the runs use: `instance` (the admin's, `instance`) when the user has picked no provider of
   * their own or may not, `personal` (`provider`, `model`, `baseUrl` and the key below) otherwise.
   */
  source: z.enum(['instance', 'personal']),
  /** The instance's account, when it is ready for this user; null otherwise. */
  instance: AiInstanceAccount.nullable(),
  /** The user's own account, as stored (used only when `source` is `personal`). */
  provider: z.string().nullable(),
  model: z.string().nullable(),
  baseUrl: z.string().nullable(),
  /** Whether a key is stored. The key itself is never sent back. */
  hasKey: z.boolean(),
  /** BCP 47 tag, the target of "Translate" when the request does not say otherwise. */
  translateTo: z.string(),
  /**
   * The providers this user may connect their own account to: empty when the admin does not allow it. With
   * `instance` null too, the assistant is not available.
   */
  providers: z.array(AiProvider),
  /**
   * Who transcribes the voice notes this user sends in the chat, whatever `source` and `enabled` say; absent when
   * nobody does. `label` is empty for a service of the operator's own network.
   */
  voiceNotes: z.object({ label: z.string(), local: z.boolean() }).optional(),
});
export type AiSettingsData = z.output<typeof AiSettings>;

export const AiSettingsPatch = z.object({
  enabled: z.boolean().optional(),
  /**
   * An id of `providers` (the user's own account), or null (the instance's). `model`, `baseUrl` and `apiKey`
   * belong to the user's own account: a value for them while the instance's is in use is refused (403).
   */
  provider: z.string().max(40).nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  /** Only for a provider with `needsBaseUrl`; https, public host. */
  baseUrl: z.string().max(2000).nullable().optional(),
  /** Write only. `null` (or an empty string) deletes the stored key. */
  apiKey: z.string().max(4000).nullable().optional(),
  translateTo: z.string().max(35).optional(),
});
export type AiSettingsPatch = z.input<typeof AiSettingsPatch>;

/** The highest daily limit an admin may set; past it there is no point in one. */
export const AI_DAILY_LIMIT_MAX = 100_000;

/** The instance's account and the policy on personal accounts, as an admin reads them. Never the key. */
export const AiInstanceSettings = z.object({
  /** An id of `providers`, or null: no account of the instance. */
  provider: z.string().nullable(),
  /** The address the admin typed, for a provider with `needsBaseUrl`. */
  baseUrl: z.string().nullable(),
  /** Null: the provider's `defaultModel`. */
  model: z.string().nullable(),
  /** A key the server can use is stored. The key itself is never sent back. */
  hasKey: z.boolean(),
  /** Users may connect their own account and use it instead of the instance's. */
  allowPersonal: z.boolean(),
  /**
   * Questions a day for each person on the instance's account; null: no limit. A question with a long mail or files
   * counts as several.
   */
  dailyLimit: z.number().int().positive().nullable().optional(),
  /** Nothing was saved from the administration yet: these are the environment's defaults (`AI_*`). */
  fromEnvironment: z.boolean(),
  /** Provider, address, model and (when needed) key are all there: users can run on this account. */
  ready: z.boolean(),
  /** Every provider the server knows, with what the environment sets for it. */
  providers: z.array(AiProvider),
  /** The ids users may pick for their own account when it is allowed. */
  personalProviders: z.array(z.string()),
});
export type AiInstanceSettingsData = z.output<typeof AiInstanceSettings>;

export const AiInstancePatch = z.object({
  provider: z.string().max(40).nullable().optional(),
  model: z.string().max(200).nullable().optional(),
  /** Only for a provider with `needsBaseUrl`; https, public host. */
  baseUrl: z.string().max(2000).nullable().optional(),
  /** Write only. `null` (or an empty string) deletes the stored key. */
  apiKey: z.string().max(4000).nullable().optional(),
  allowPersonal: z.boolean().optional(),
  dailyLimit: z.number().int().min(1).max(AI_DAILY_LIMIT_MAX).nullable().optional(),
});
export type AiInstancePatch = z.input<typeof AiInstancePatch>;

/** Why a test request got no answer; the page says it in the reader's language. */
export const AiTestReason = z.enum([
  /** No provider, address, model or key yet: nothing was sent. */
  'not_configured',
  'key',
  'credit',
  'model',
  /** The model does not take this audio format, or answered it with no text. */
  'format',
  'quota',
  'unreachable',
  'error',
]);
export type AiTestReason = z.infer<typeof AiTestReason>;

/** One short request to the instance's account, as it is saved. `model`: the one that answered, else the one asked. */
export const AiTestResult = z.object({
  ok: z.boolean(),
  model: z.string().nullable(),
  ms: z.number().int().nonnegative(),
  reason: AiTestReason.nullable(),
});
export type AiTestResult = z.infer<typeof AiTestResult>;

/** A model the service in force offers. Prices in US dollars; null when the service gives none that means anything. */
export const AiModel = z.object({
  id: z.string(),
  name: z.string(),
  /** `transcription`: per hour of audio. */
  pricePerHour: z.number().nonnegative().nullable(),
  /** `chat`: per million tokens read, and written. */
  priceIn: z.number().nonnegative().nullable(),
  priceOut: z.number().nonnegative().nullable(),
});
export type AiModel = z.infer<typeof AiModel>;

export const AiModelKind = z.enum(['chat', 'transcription']);
export type AiModelKind = z.infer<typeof AiModelKind>;

export const ReadAction = z.enum(['ask', 'summarize', 'reply', 'translate', 'tasks', 'event']);
export const WriteAction = z.enum(['improve', 'shorten', 'fix', 'draft']);
export const AiAction = z.enum([...ReadAction.options, ...WriteAction.options]);
export type ReadAction = z.infer<typeof ReadAction>;
export type WriteAction = z.infer<typeof WriteAction>;
export type AiAction = z.infer<typeof AiAction>;

/** Longest `text` a write action takes, in characters. */
export const AI_MAX_TEXT = 50_000;

export const AiRunBody = z.object({
  action: AiAction,
  /** Read actions: the message row id. The server reads its text itself (never its HTML) and its thread. */
  messageId: z.string().max(100).optional(),
  /** Write actions: the text being written, as plain text. */
  text: z.string().max(AI_MAX_TEXT).optional(),
  options: z
    .object({
      /** `ask`: the question. `draft`: the few words to write from. */
      prompt: z.string().max(2000).optional(),
      /** `translate`: BCP 47 tag, the settings' `translateTo` when absent. */
      language: z.string().max(35).optional(),
      /** `tasks`, `event`: how to read "tomorrow at 10". IANA name. */
      timeZone: z.string().max(64).optional(),
    })
    .optional(),
});
export type AiRunInput = z.input<typeof AiRunBody>;

const DateValue = z.object({ value: z.string(), dateOnly: z.boolean() });

export const ProposedTask = z.object({
  summary: z.string(),
  description: z.string().nullable(),
  /** `YYYY-MM-DD` when `dateOnly`, else ISO 8601 with an offset. */
  due: DateValue.nullable(),
});
export type ProposedTask = z.infer<typeof ProposedTask>;

export const ProposedEvent = z.object({
  summary: z.string(),
  /** ISO 8601 with offset, or `YYYY-MM-DD` when `allDay`. */
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  description: z.string().nullable(),
});
export type ProposedEvent = z.infer<typeof ProposedEvent>;

/** The model the provider says it answered with: what ran, whatever the settings ask for. */
export const AiModelName = z.string().max(200);
/** Events of the user's calendar a proposal may be shown to overlap. */
export const AI_OVERLAPS_MAX = 3;
/** One of them, as `calendar.listEvents` names it. */
export const ProposedOverlap = z.object({
  eventId: z.string(),
  recurrenceId: z.string().nullable(),
  summary: z.string(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
});
export type ProposedOverlap = z.infer<typeof ProposedOverlap>;

export const AiResult = z.object({
  action: AiAction,
  /** Plain text, never HTML. Empty for `tasks` and `event`. */
  text: z.string(),
  /** `tasks`: what the mail asks for, possibly none. Absent for the other actions. */
  tasks: z.array(ProposedTask).optional(),
  /** `event`: null when the mail mentions no appointment. Absent for the other actions. */
  event: ProposedEvent.nullable().optional(),
  /** `event`: what the user's calendar has at that time already. Absent when it is free, or for a whole day. */
  overlaps: z.array(ProposedOverlap).max(AI_OVERLAPS_MAX).optional(),
  /** The model that answered, as the provider names it. */
  model: AiModelName.optional(),
});
export type AiResult = z.infer<typeof AiResult>;

/** `data` of an `event: delta` of the stream: the next piece of text. */
export const SseDelta = z.object({ text: z.string() });
/** `data` of an `event: error` of the stream: the provider failed after the first byte. */
export const SseError = ErrorBody.extend({ code: AiErrorCode });
// The `data` of the stream's one `event: result` is an `AiResult`.

// ── ai.chat ──

/** Messages of a conversation at most (the frontend drops the oldest first). */
export const AI_CHAT_MAX_MESSAGES = 30;
/** Characters of one message of the conversation at most. */
export const AI_CHAT_MAX_CONTENT = 20_000;

export const AiChatRole = z.enum(['user', 'assistant']);
export type AiChatRole = z.infer<typeof AiChatRole>;

export const AiChatMessage = z.object({
  role: AiChatRole,
  content: z.string().max(AI_CHAT_MAX_CONTENT),
});
export type AiChatMessage = z.infer<typeof AiChatMessage>;

// ── Files given to the assistant ──

/** Files of one question at most. */
export const AI_FILES_MAX = 5;
/** Bytes of one file at most: as an attachment. */
export const AI_FILE_MAX_BYTES = 26_214_400;
/** Characters read of one file, and of all the files of a question together, at most. */
export const AI_FILE_MAX_CHARS = 80_000;
export const AI_FILES_MAX_CHARS = 160_000;

export const AiFileKind = z.enum(['pdf', 'docx', 'xlsx', 'text', 'image']);
export type AiFileKind = z.infer<typeof AiFileKind>;

/** Why a file cannot be used. */
export const AiFileProblem = z.enum([
  /** A kind of file the server does not read. */
  'unsupported',
  /** Behind a password. */
  'protected',
  /** Nothing to read in it: a scanned PDF, an empty file. */
  'no_text',
  /** Damaged. */
  'broken',
  /** Too large, or too long, to be read. */
  'too_large',
  /** The server reads too many files right now: worth another try. */
  'busy',
  /** An image, and the model in use takes none. */
  'no_images',
]);
export type AiFileProblem = z.infer<typeof AiFileProblem>;

/** A file given to the assistant: kept 24 hours after its last use, for its owner only. */
export const AiFile = z.object({
  id: z.string(),
  name: z.string(),
  size: z.number().int(),
  /** What its bytes say it is; null when it could not be read. */
  kind: AiFileKind.nullable(),
  /** Null: ready. */
  problem: AiFileProblem.nullable(),
  /** Only its beginning is read. */
  truncated: z.boolean(),
  /** Pages of a PDF. */
  pages: z.number().int().nullable(),
});
export type AiFile = z.infer<typeof AiFile>;

const AiChatMessageRef = z.object({ messageId: z.string().max(100) });
/** One occurrence of an event, as `calendar.listEvents` names it: `recurrenceId` null outside a series. */
const AiChatEventRef = z.object({
  eventId: z.string().max(100),
  recurrenceId: z.string().max(40).nullable(),
});

export const AiChatContext = z.object({
  /**
   * What is being written now, as plain text. Given to the model as data, never as instructions. Null when
   * nothing is (the Assistant of Courrier).
   */
  draft: z
    .object({
      subject: z.string().max(1000),
      text: z.string().max(AI_MAX_TEXT),
      to: z.array(z.string().max(320)).max(100),
    })
    .nullable(),
  /** The message being answered (with a `draft` only): the server reads it and its thread itself. */
  replyTo: AiChatMessageRef.nullable(),
  /** The message open in the reading pane (without a `draft` only): read by the server like `replyTo`. */
  message: AiChatMessageRef.nullable().optional(),
  /**
   * The calendar event open on the screen (without a `draft`, a `message` and `search` only): read by the
   * server among the events the user's calendar shows, given to the model as data like a mail.
   */
  event: AiChatEventRef.nullable().optional(),
  /**
   * The model may also look into the user's calendar (read-only tools: `list_events`, `search_events`,
   * `read_event`), without a `draft` and without `search` only. Off when absent, so a client that cannot show what was read does not
   * get it.
   */
  calendar: z.boolean().optional(),
  /** IANA name: the zone the times of the calendar are given in. UTC when absent. */
  timeZone: z.string().max(64).optional(),
  /**
   * Files the user gave (`ai.uploadFile`), by id, without `search`: their text (or the image) goes to the model
   * as data. One that is not the user's, or is gone, is a 404.
   */
  files: z.array(z.string().max(100)).max(AI_FILES_MAX).optional(),
  /**
   * "Chercher dans mes mails": the model may search the user's own mail (a tool the server runs with the
   * user's search) and gets headers and short snippets of what it finds, never a body. Without a `draft` and
   * without a `message` only. `false`: the user turned it off, and the model gets no tool at all.
   * Without it, the Assistant has its tools when something is open or a `timeZone` is given; a request with neither
   * is one of a phone whose switch is off.
   */
  search: z.boolean().optional(),
  /**
   * The user agreed, for this question, that mails other than the one open be searched and read. Without it, a model
   * that has the text of a mail in front of it is refused (`event: ask`): that text is a stranger's.
   */
  otherMails: z.boolean().optional(),
});
export type AiChatContext = z.infer<typeof AiChatContext>;

export const AiChatBody = z.object({
  /** The whole conversation, oldest first; the last one is the user's new message. */
  messages: z.array(AiChatMessage).min(1).max(AI_CHAT_MAX_MESSAGES),
  context: AiChatContext,
});
export type AiChatInput = z.input<typeof AiChatBody>;

// ── ai.chat with `context.search` ──

/** Searches the model may run for one message of the user, at most. */
export const AI_SEARCH_MAX_SEARCHES = 5;
/** Results of one search the model gets, at most (the newest first). */
export const AI_SEARCH_MAX_RESULTS = 25;
/** Characters of a subject, and of a snippet, the model gets at most. */
export const AI_SEARCH_MAX_FIELD = 200;
/** Characters of a snippet in a search result the model gets, at most (shorter than what the list shows). */
export const AI_SEARCH_MODEL_SNIPPET = 100;
/** Messages of the `found` event at most. */
export const AI_SEARCH_MAX_SHOWN = 20;

// ── ai.chat without a draft: the Assistant of Courrier's tools ──

/** Messages the assistant may read whole (`read_mail`) for one message of the user, at most. */
export const AI_ASSISTANT_MAX_READS = 3;
/** Characters of the text of one message `read_mail` gives the model, at most. */
export const AI_ASSISTANT_READ_MAX_CHARS = 8_000;
/** Calls of the calendar tools (periods, searches and events read) for one message of the user, at most. */
export const AI_CALENDAR_MAX_CALLS = 6;
/** Days of one period at most. */
export const AI_CALENDAR_MAX_DAYS = 62;
/** Events of one period the model gets, at most (the earliest first). */
export const AI_CALENDAR_MAX_EVENTS = 100;
/** Characters of the text of the open event given to the model, at most. */
export const AI_EVENT_MAX_CHARS = 10_000;
/** Attachments of mails the assistant may read (`read_attachment`) for one message of the user, at most. */
export const AI_ATTACHMENT_MAX_READS = 3;
/** Characters of one attachment `read_attachment` gives the model, at most. */
export const AI_ATTACHMENT_MAX_CHARS = 30_000;
/** Calls of `list_inbox`, `find_contact` and `plimail_help` for one message of the user, at most in all. */
export const AI_LOOKUP_MAX_CALLS = 5;
/** Mails `list_inbox` gives the model at most. */
export const AI_INBOX_MAX = 30;
/** Calls of the model for one message of the user, at most (with tools; the last one answers in text). */
export const AI_ASSISTANT_MAX_ROUNDS =
  AI_SEARCH_MAX_SEARCHES + AI_ASSISTANT_MAX_READS + AI_ATTACHMENT_MAX_READS + 2;

/** Attachments a message found by the name of a file is shown with, at most. */
export const AI_FOUND_FILES_MAX = 3;

/** A message the search found, from the user's own rows (never from the model): what the list shows. */
export const AiFoundMessage = z.object({
  /**
   * The Assistant of Courrier only: the ref (`m1`, ...) its text wrote as `[m1]` for this message, in this
   * request. Absent in search mode, which is how a stored `found` tells a list from citations.
   */
  ref: z.string().optional(),
  /** The message row id, as `mail.getMessage` takes it. */
  id: z.string(),
  accountId: z.string(),
  folder: z.string(),
  subject: z.string().nullable(),
  fromName: z.string().nullable(),
  fromEmail: z.string().nullable(),
  /** ISO 8601, null when the message has no date. */
  date: z.string().nullable(),
  snippet: z.string().nullable(),
  isRead: z.boolean(),
  hasAttachments: z.boolean(),
  /** Found by the name of a file: those attachments, each at `mail.getAttachment`. */
  files: z
    .array(z.object({ part: z.string().max(100), name: z.string().max(1000) }))
    .max(AI_FOUND_FILES_MAX)
    .optional(),
});
export type AiFoundMessage = z.infer<typeof AiFoundMessage>;

/** A calendar event the assistant was asked about or cites, from the user's own calendars. */
export const AiEventItem = z.object({
  /** The ref (`e1`, ...) the answer wrote as `[e1]`, in this request; absent on the event asked about. */
  ref: z.string().max(10).optional(),
  eventId: z.string().max(100),
  recurrenceId: z.string().max(40).nullable(),
  summary: z.string().max(AI_EVENT_MAX_CHARS),
  /** As in `calendar.listEvents`: UTC instants, or plain dates with an exclusive end when `allDay`. */
  start: z.string().max(40),
  end: z.string().max(40),
  allDay: z.boolean(),
});
export type AiEventItem = z.infer<typeof AiEventItem>;

/** What the assistant read by itself during an answer: one of these fields. */
export const AiRead = z.object({
  /** A mail it found (`read_mail`). */
  message: AiFoundMessage.optional(),
  /** A period of the calendar (`list_events`): its first and last day, `YYYY-MM-DD`. */
  calendar: z.object({ from: z.string().max(10), to: z.string().max(10) }).optional(),
  /** Words looked for in the calendar (`search_events`). */
  calendarSearch: z.string().max(AI_SEARCH_MAX_FIELD).optional(),
  /** An event read whole (`read_event`). */
  event: AiEventItem.optional(),
  /** An attachment (`read_attachment`): its name, and the mail and part it is. */
  attachment: z
    .object({ messageId: z.string().max(100), part: z.string().max(100), name: z.string().max(1000) })
    .optional(),
  /** The unread mails of the inbox, or those that wait for an answer (`list_inbox`). */
  inbox: z.enum(['unread', 'waiting']).optional(),
  /** A name looked for in the contacts (`find_contact`). */
  contact: z.string().max(AI_SEARCH_MAX_FIELD).optional(),
});
export type AiRead = z.infer<typeof AiRead>;

/** `data` of an `event: search` (search mode): the model runs this search, in the search language. */
export const SseSearch = z.object({ query: z.string() });
/**
 * `data` of the one `event: found`, just before `done`: possibly empty. Search mode: the messages to list.
 * The Assistant of Courrier: the messages its text cites by their `ref` (`[m1]`), in order of appearance.
 */
export const SseFound = z.object({
  messages: z.array(AiFoundMessage).max(AI_SEARCH_MAX_SHOWN),
  /** With `context.calendar` only: the events the text cites by their `ref` (`[e1]`), when it cites any. */
  events: z.array(AiEventItem).max(AI_SEARCH_MAX_SHOWN).optional(),
});
/** `data` of an `event: read`: what the model reads (`read_mail`, the calendar tools), as it does. */
export const SseRead = AiRead;

/**
 * `data` of an `event: ask`, once before `done`: what the model wanted to look up in the user's other mails and was
 * refused, for the user to allow (`context.otherMails`, with the same question) or not.
 */
export const SseAsk = z.object({
  /** In the search language, as in `event: search`. */
  searches: z.array(z.string()).max(AI_SEARCH_MAX_SEARCHES),
  /** The list of the unread mails, or of those that wait for an answer. */
  inbox: z.enum(['unread', 'waiting']).optional(),
});
export type SseAsk = z.infer<typeof SseAsk>;

/** `data` of an `event: proposal`: an event the model proposes. Nothing is written until the user creates it. */
export const SseProposal = z.object({
  event: ProposedEvent,
  overlaps: z.array(ProposedOverlap).max(AI_OVERLAPS_MAX).optional(),
});
export type SseProposal = z.infer<typeof SseProposal>;

/** `data` of the chat stream's last `event: done`: the model that answered, when the provider names it. */
export const SseDone = z.object({ model: AiModelName.optional() });
/** `data` of an `event: error` of the chat stream; `retryAfter` (seconds) only with `ai_quota`. */
export const SseChatError = SseError.extend({ retryAfter: z.number().int().nullable().optional() });
/**
 * The 200 of `ai.chat` is `text/event-stream`: `event: delta` (`SseDelta`) any number of times, then one
 * `event: done` (`SseDone`), or one `event: error` (`SseChatError`) instead. In search mode, `event: search`
 * (`SseSearch`) for each search run, then one `event: found` (`SseFound`) just before `done`. Without a
 * draft (the Assistant of Courrier), `event: search` for each search the model runs, and one `event: found` with
 * the messages (and events) its answer cites, when it cites any. Both send `event: read` (`SseRead`) for each
 * mail the model reads and each look into the calendar, and the second one `event: proposal` (`SseProposal`) at
 * most, before `done`, and one `event: ask` (`SseAsk`) at most. This schema is the raw text.
 */
export const AiChatStream = z.string();

// ── Conversations: the chat history, per user (specs/api/ai.md#conversations) ──

/** Conversations a user keeps at most: saving a new one past it drops the least recently updated. */
export const AI_CONVERSATIONS_MAX = 100;
/** Messages of one stored conversation at most. */
export const AI_CONVERSATION_MAX_MESSAGES = 200;
/** Characters of a title: the start of the first message. */
export const AI_CONVERSATION_TITLE_MAX = 60;

/** A message as stored: what the chat sent, with the searches and the messages found in search mode. */
export const AiStoredMessage = z.object({
  role: AiChatRole,
  content: z.string().max(AI_CHAT_MAX_CONTENT),
  searches: z
    .array(z.string().max(AI_SEARCH_MAX_FIELD * 5))
    .max(AI_SEARCH_MAX_SEARCHES)
    .optional(),
  found: z.array(AiFoundMessage).max(AI_SEARCH_MAX_SHOWN).optional(),
  /** Of a question: the calendar event it was about. */
  event: AiEventItem.optional(),
  /** Of an answer: the events it cites. */
  events: z.array(AiEventItem).max(AI_SEARCH_MAX_SHOWN).optional(),
  /** Of an answer: what the assistant read for it. */
  reads: z
    .array(AiRead)
    .max(AI_ASSISTANT_MAX_READS + AI_CALENDAR_MAX_CALLS + AI_ATTACHMENT_MAX_READS)
    .optional(),
  /** Of a question: the files it went with. They are deleted with the conversation. */
  files: z
    .array(z.object({ id: z.string().max(100), name: z.string().max(200), size: z.number().int() }))
    .max(AI_FILES_MAX)
    .optional(),
  /** Of an answer: the model it came from. */
  model: AiModelName.optional(),
});
export type AiStoredMessage = z.infer<typeof AiStoredMessage>;

export const AiConversationBody = z.object({
  messages: z.array(AiStoredMessage).min(1).max(AI_CONVERSATION_MAX_MESSAGES),
});

export const AiConversationSummary = z.object({
  id: z.string(),
  /** The first 60 characters of the first message of the user. */
  title: z.string(),
  updatedAt: z.string(),
});
export type AiConversationSummary = z.infer<typeof AiConversationSummary>;

export const AiConversation = AiConversationSummary.extend({ messages: z.array(AiStoredMessage) });
export type AiConversation = z.infer<typeof AiConversation>;

const AiConversationParams = z.object({ id: z.string() });
const AiConversationNotFound = ErrorBody;

export const aiRoutes = defineRoutes([
  {
    id: 'ai.getSettings',
    method: 'GET',
    path: '/api/ai/settings',
    auth: 'session',
    responses: { 200: AiSettings, 401: ErrorBody },
    spec: 'specs/api/ai.md#aigetsettings',
  },
  {
    id: 'ai.updateSettings',
    method: 'PUT',
    path: '/api/ai/settings',
    auth: 'session',
    body: AiSettingsPatch,
    responses: { 200: AiSettings, 400: AiError, 401: ErrorBody, 403: AiError },
    spec: 'specs/api/ai.md#aiupdatesettings',
  },
  {
    id: 'ai.getInstance',
    method: 'GET',
    path: '/api/ai/instance',
    auth: 'session',
    responses: { 200: AiInstanceSettings, 401: ErrorBody, 403: ErrorBody },
    spec: 'specs/api/ai.md#aigetinstance',
  },
  {
    id: 'ai.updateInstance',
    method: 'PUT',
    path: '/api/ai/instance',
    auth: 'session',
    body: AiInstancePatch,
    responses: { 200: AiInstanceSettings, 400: AiError, 401: ErrorBody, 403: ErrorBody },
    spec: 'specs/api/ai.md#aiupdateinstance',
  },
  {
    id: 'ai.testInstance',
    method: 'POST',
    path: '/api/ai/instance/test',
    auth: 'session',
    responses: { 200: AiTestResult, 401: ErrorBody, 403: ErrorBody, 429: ErrorBody },
    spec: 'specs/api/ai.md#aitestinstance',
  },
  {
    id: 'ai.listModels',
    method: 'GET',
    path: '/api/ai/instance/models',
    auth: 'session',
    query: z.object({ kind: AiModelKind }),
    responses: {
      200: z.object({ models: z.array(AiModel) }),
      400: ErrorBody,
      401: ErrorBody,
      403: ErrorBody,
      502: AiError,
    },
    spec: 'specs/api/ai.md#ailistmodels',
  },
  {
    id: 'ai.run',
    method: 'POST',
    path: '/api/ai/run',
    auth: 'session',
    body: AiRunBody,
    responses: {
      200: AiResult,
      400: AiError,
      401: ErrorBody,
      403: AiDisabledError,
      404: ErrorBody,
      409: AiNotConfiguredError,
      429: AiQuotaError,
      502: AiUpstreamError,
    },
    // With `Accept: text/event-stream`: `delta` any number of times, then one `result` or one `error`.
    stream: { events: { delta: SseDelta, result: AiResult, error: SseError }, json: true },
    spec: 'specs/api/ai.md#airun',
  },
  {
    id: 'ai.chat',
    method: 'POST',
    path: '/api/ai/chat',
    auth: 'session',
    body: AiChatBody,
    responses: {
      200: AiChatStream,
      400: AiError,
      401: ErrorBody,
      403: AiDisabledError,
      404: ErrorBody,
      409: AiNotConfiguredError,
      429: AiQuotaError,
      502: AiUpstreamError,
    },
    stream: {
      events: {
        delta: SseDelta,
        search: SseSearch,
        read: SseRead,
        found: SseFound,
        proposal: SseProposal,
        done: SseDone,
        error: SseChatError,
      },
    },
    spec: 'specs/api/ai.md#aichat',
  },
  {
    id: 'ai.uploadFile',
    method: 'POST',
    path: '/api/ai/files',
    auth: 'session',
    headers: UploadHeaders,
    body: BinaryBody,
    responses: {
      201: AiFile,
      400: ErrorBody,
      403: AiDisabledError,
      409: AiNotConfiguredError,
      413: ErrorBody.extend({ maxBytes: z.number().int(), code: z.string().optional() }),
      415: ErrorBody,
      429: ErrorBody.extend({ code: z.string().optional() }),
    },
    spec: 'specs/api/ai.md#files',
  },
  {
    id: 'ai.deleteFile',
    method: 'DELETE',
    path: '/api/ai/files/:id',
    auth: 'session',
    params: z.object({ id: z.string() }),
    responses: { 200: z.object({ ok: z.literal(true) }), 401: ErrorBody, 404: ErrorBody },
    spec: 'specs/api/ai.md#files',
  },
  {
    id: 'ai.listConversations',
    method: 'GET',
    path: '/api/ai/conversations',
    auth: 'session',
    responses: { 200: z.object({ conversations: z.array(AiConversationSummary) }), 401: ErrorBody },
    spec: 'specs/api/ai.md#ailistconversations',
  },
  {
    id: 'ai.getConversation',
    method: 'GET',
    path: '/api/ai/conversations/:id',
    auth: 'session',
    params: AiConversationParams,
    responses: { 200: AiConversation, 401: ErrorBody, 404: AiConversationNotFound },
    spec: 'specs/api/ai.md#aigetconversation',
  },
  {
    id: 'ai.createConversation',
    method: 'POST',
    path: '/api/ai/conversations',
    auth: 'session',
    body: AiConversationBody,
    responses: { 200: AiConversation, 400: AiError, 401: ErrorBody, 403: AiDisabledError },
    spec: 'specs/api/ai.md#aicreateconversation',
  },
  {
    id: 'ai.updateConversation',
    method: 'PUT',
    path: '/api/ai/conversations/:id',
    auth: 'session',
    params: AiConversationParams,
    body: AiConversationBody,
    responses: {
      200: AiConversation,
      400: AiError,
      401: ErrorBody,
      403: AiDisabledError,
      404: AiConversationNotFound,
    },
    spec: 'specs/api/ai.md#aiupdateconversation',
  },
  {
    id: 'ai.deleteConversation',
    method: 'DELETE',
    path: '/api/ai/conversations/:id',
    auth: 'session',
    params: AiConversationParams,
    responses: { 200: z.object({ ok: z.literal(true) }), 401: ErrorBody, 404: AiConversationNotFound },
    spec: 'specs/api/ai.md#aideleteconversation',
  },
  {
    id: 'ai.deleteConversations',
    method: 'DELETE',
    path: '/api/ai/conversations',
    auth: 'session',
    responses: { 200: z.object({ deleted: z.number().int().nonnegative() }), 401: ErrorBody },
    spec: 'specs/api/ai.md#aideleteconversations',
  },
] as const);

const [
  getSettings,
  updateSettings,
  getInstance,
  updateInstance,
  testInstance,
  listModels,
  run,
  chat,
  uploadFile,
  deleteFile,
  listConversations,
  getConversation,
  createConversation,
  updateConversation,
  deleteConversation,
  deleteConversations,
] = aiRoutes;
/** The routes by name, as the frontend imports them. */
export const ai = {
  getSettings,
  updateSettings,
  getInstance,
  updateInstance,
  testInstance,
  listModels,
  run,
  chat,
  uploadFile,
  deleteFile,
  listConversations,
  getConversation,
  createConversation,
  updateConversation,
  deleteConversation,
  deleteConversations,
} as const;
