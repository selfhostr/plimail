# Team chat: voice notes

A member records a voice note and sends it to a conversation. The server transcribes it in the background with
the instance's speech-to-text service, and any member can ask for a summary of a long one. New in v2.2, server
and web; the mobile apps follow this contract. Shapes and routes: `packages/contract/src/api/chat-voice.ts`.
Server: `apps/api/src/chat/voice.ts`, `apps/api/src/ai/transcribe.ts`, `apps/api/src/routes/chatVoice.ts`.
Storage: migration `0083_chat_voice_notes` (new table only).

## Model

- A voice note is a chat file ([chat.md#files](chat.md#files)) with extra data: it is uploaded with
  [chat.uploadAttachment](chat.md#chatuploadattachment), sent with [chat.send](chat.md#chatsend)
  (`attachmentIds`, usually one, `text` may be empty) and downloaded with
  [chat.getAttachment](chat.md#chatgetattachment). Its `ChatAttachment` carries `voice`; every other file has
  `voice: null`.
- `ChatVoice`: `{ durationMs, waveform: number[], transcript: ChatVoiceTranscript }`.
  - `durationMs`: 1 to 300000 (5 minutes), as declared by the recorder at upload.
  - `waveform`: 1 to 64 integers from 0 to 100, the loudness of equal slices of the note, for the bars of the
    player. Computed by the client at upload (no server decoding).
- `ChatVoiceTranscript`: `{ status, text: string | null, language: string | null, words: number, summary: string |
  null }`.
  - `status`: `pending` (queued or running), `done`, `failed` (the provider failed, or the note could not be
    read), `unavailable` (no transcription service was set up, or the sender's AI quota was used up, when the note
    was sent). A note that is `failed` or `unavailable` is not retried: it stays playable and says so discreetly.
  - `text`: the transcription in the language of the note (never translated); null unless `done`. Empty-speech
    notes are `done` with `text: ""`.
  - `language`: BCP 47 tag when the provider says it, else null.
  - `words`: word count of `text` (0 when none). A client offers « Summarize » only when `words >= 40`
    (`CHAT_VOICE_SUMMARY_MIN_WORDS`).
  - `summary`: the cached summary, once someone asked for it; the same for every member.

## Upload

[chat.uploadAttachment](chat.md#chatuploadattachment) marks a file as a voice note with two request headers:

- `X-Voice-Duration-Ms`: whole milliseconds, 1 to 300000. Absent: an ordinary file (the voice headers below are
  then ignored).
- `X-Voice-Waveform`: comma-separated integers 0 to 100, 1 to 64 of them.

For a voice note the server checks, in this order, and refuses with the code in `code`:

1. The headers: `400 chat_voice_invalid` (duration out of range, or an unreadable waveform).
2. The size: at most `CHAT_VOICE_MAX_BYTES` (8 MiB) and the usual file limit: `413 chat_voice_too_large` with `maxBytes`.
3. The type, read from the first bytes and never trusted from the client: WebM or Matroska (`audio/webm`), MP4 or
   M4A (`audio/mp4`), Ogg (`audio/ogg`), MP3 (`audio/mpeg`). Anything else, including a video that is not one of
   these, an image or a WAV file: `415 chat_voice_type`. The note is stored and served under the sniffed type.

The usual rules of files apply (membership, pending quota, 60 uploads per minute, the file is invisible to others
until sent). A sent voice note is served as a download like every non-image file (`Content-Disposition:
attachment`, the same safety headers); the web plays it from the downloaded bytes.

## Transcription

When a message with a voice note is sent, the server queues one background job per note, after the answer to
[chat.send](chat.md#chatsend):

1. No speech-to-text service ([below](#the-transcription-service)), or AI turned off for the sender by an administrator
   (`users.ai_enabled`): `unavailable` at once, nothing is sent.
2. The sender's hourly AI quota (`ai.runsPerHour`, the same counter as the assistant) is charged one unit per started MiB of the
   audio (its declared length is not trusted; a note never costs more than the whole hourly quota), and their
   [day](ai.md#daily-limit) one question for every 500 kB. Over one of them: `unavailable`. The quota is the sender's, not
   the readers'.
3. Otherwise `pending`; the audio goes to `POST {base}/audio/transcriptions` (multipart: `file`, `model`,
   `response_format=json`; no `language`, so the provider detects the language of the note). The answer's `text`
   (and `language` when given) is stored, status `done`; any failure is logged without the audio and stored as
   `failed`, and the units of the hour are given back (not what it counts in the day), except when the service did not
   answer in time (it may have done the work).
4. Each change of status is pushed to every member of the conversation as a [WebSocket](#websocket) event.

A job is lost when the process stops: on read, a note still `pending` after 10 minutes is reported `failed`. At
one transcription of a sender runs at a time (the next waits its turn in the same process).

The audio leaves the server only for the service the admin configured, through the outbound guard (https, public
address) unless the address comes from the environment.

## The transcription service

An OpenAI-compatible speech-to-text endpoint: `POST {baseUrl}/audio/transcriptions`, which OpenAI, Mistral
(Voxtral) and self-hosted Whisper servers (speaches / faster-whisper-server, whisper.cpp server) answer. It is
resolved in this order, on every job (a change needs no restart), unless an admin turned the transcription off (`off`):
nothing serves then, and what was saved is kept for when it is back.

1. The admin's own service ([chatAdmin.updateTranscription](#chatadminupdatetranscription)): a `baseUrl` (https,
   public host), a `model` and optionally a key, stored in the database (the key encrypted and bound to the
   address it was given for, like the other integration keys).
2. The environment, as a fallback: `AI_TRANSCRIPTION_URL` (a trusted operator address: http and private addresses
   allowed, for a Whisper server beside Plimail), `AI_TRANSCRIPTION_MODEL`. The key still comes from the
   administration. No variable is required.
3. By default, the instance's AI account ([ai.md#instance-account](ai.md)), when its provider speaks the OpenAI
   protocol (OpenAI-compatible, Mistral) and is ready: its address and key, with the model `whisper-1`
   (`voxtral-mini-latest` for Mistral, `mistralai/voxtral-mini-transcribe-3-1` when the address is openrouter.ai,
   whose model ids are `vendor/model`) unless the admin set one. The same default applies to an address from steps 1
   and 2 when no model is set. Ollama and Anthropic cannot transcribe.

### Audio formats

A note is sent as it was recorded: MP4 with AAC (`voice.m4a`: iPhone, Safari) or WebM with Opus (`voice.webm`:
Chrome, Firefox). The server does not convert audio. OpenRouter hands the file to the provider as it is, and not
every model reads both: Cohere's (`cohere/transcribe-2`, `cohere/transcribe-2-nano`) document FLAC, MP3, OGG and WAV
only. So on OpenRouter, once per note and never more:

- the model refuses the format (a `415`, or an error whose words are about the format), or answers with no text: the
  note goes to `openai/whisper-large-v3-turbo`, which reads both. When that one hears nothing either, the note is
  silent: `done` with an empty text;
- OpenRouter does not know the model: the note goes to `mistralai/voxtral-mini-transcribe-3-0`.

The log says which model answered instead, without the audio or the text. Any other failure (key, credit, network)
stands, as does every failure on another service, where no second model is known.

[chat.me](chat.md#chatme) says `features.voiceTranscription: true` when one of them is usable. Without one, voice
notes still work: they are sent and played, and the web shows a discreet « Transcription unavailable ».

## chatAdmin.getTranscription

`GET /api/admin/chat/transcription`. Instance admin. 200 `ChatTranscriptionSettings`: `{ baseUrl: string | null,
model: string | null, hasKey: boolean, defaultModel: string, via: "own" | "environment" | "instance" | null,
shared: "environment" | "instance" | null, off: boolean, ready: boolean }`. `baseUrl`, `model` are the admin's saved values (null: none); `via` says where the service in
force comes from (null: none, `ready` false); `defaultModel` is the model used when `model` is null; `shared` is what
serves, or would, without an address of the admin's.

## chatAdmin.updateTranscription

`PUT /api/admin/chat/transcription`. Instance admin. Body `{ baseUrl?: string | null, model?: string | null,
apiKey?: string | null, off?: boolean }`; a missing field is kept, null or an empty string clears it. `baseUrl` must be an https
URL on a public host (`400 { "code": "invalid_base_url" }`). Changing the address drops the stored key unless a
new one is sent (a key is never sent to another address than the one it was given for). 200
`ChatTranscriptionSettings`. Never returns the key.

## chatAdmin.testTranscription

`POST /api/admin/chat/transcription/test`. Instance admin. No body. Sends a built-in recording of three seconds, in
French, to the service in force in both formats of the [recorders](#audio-formats), by the same path as a note.
`200 { "ok", "model": string | null, "reason": "not_configured" | null, "formats": [{ "format": "m4a" | "webm", "ok",
"model": string | null, "ms", "reason" }] }`:

- `ok`: every format gave a text. `model`: the model in force.
- of a format, `model` is the one that gave the text. When it is not the one in force, `reason` (`format`, `model`)
  says why that one was left. Without a text, `reason` is one of [ai.testInstance](ai.md#aitestinstance)'s, or `format`.

The text itself is not sent back. `429` past 20 tests in 10 minutes per admin, counted with `ai.testInstance`.

## chat.summarizeVoice

`POST /api/chat/conversations/:id/attachments/:attachmentId/summary`. Any member of the conversation. Returns
the summary of the note's transcription, computed once and cached for everyone; a cached summary is returned
without any provider call or quota.

200 `{ "summary": string, "transcript": ChatVoiceTranscript }`. Otherwise:

- `404 chat_not_found`: not a member, not a voice note, or an unsent file (as every chat route).
- `409 chat_voice_no_transcript`: the transcription is not `done` yet (or never will be).
- `409 chat_voice_too_short`: fewer than 40 words; the transcription is enough.
- `403 ai_disabled`, `409 ai_not_configured`, `429 ai_quota`, `502 ai_provider_error` / `ai_unreachable`: as
  [ai.run](ai.md#airun), the caller's own assistant account and quota (the summary goes through the same chat
  provider as the assistant, the instance's or the user's own). Nothing is cached on failure.

When the caller's account is one of their own, the summary is answered to them only: nothing is cached and no event is
sent. They choose the model and may choose the server, so what comes back is not a summary others can be shown. The first summary
cached stays; one is cut at 2000 characters.

The summary is written in the language of the transcription, in a few short sentences, and says nothing the
transcription does not. The text of the note is the only thing sent to the provider.

Members see a summary that someone else asked for in `transcript.summary` and by the `voice` event.

## Search

[chat.search](chat.md#chatsearch) also finds a message whose voice note's transcription holds `q` (same rules,
same membership bounds), so voice notes are searchable by what was said. The returned message carries the note
and its transcription as usual.

## Last message

`ChatLastMessage.excerpt` of a conversation whose last message is only a voice note is `🎤 m:ss` (its duration),
with ` (+N)` when more files follow.

## WebSocket

`chat` event, `kind: "voice"`: `{ "type": "chat", "kind": "voice", "conversationId", "messageId",
"attachmentId", "transcript": ChatVoiceTranscript }`, to every member of the conversation, when a transcription
changes status or a summary was made. Replace the `voice.transcript` of that attachment. The initial state is in
the message itself (`attachments[].voice`).

## Security

- Every query is bounded by the caller's organisation and conversation membership, read on each request; what is
  not theirs is `404 chat_not_found`, for the audio, the transcription and the summary alike. A webhook, an API
  token or another organisation reaches none of it.
- The audio and its transcription are deleted with their message's conversation (cascade). Deleting a message
  deletes its voice note and transcription (chat.md#chatdeletemessage removes the files).
- Neither the audio, the text nor a provider key is written to the logs.

## Later

Waveform computed by the server, WAV and other containers, transcription of other audio files, speaker labels,
a translation of the transcription.
