# AI assistant API

The assistant of the new frontend (issue #49, `noe/web-ai`): on a message, Summarize, Draft a reply,
Translate, Extract tasks, Add to calendar and a free question; in the composer, Improve, Shorten, Fix
and Write from a few words, and a chat about the mail being written (Discuter); a chat about
the mail being read (the Assistant of Courrier, which can search and read the user's mail with
[mail tools](#mail-tools)); a search of the user's mail described in their own words
([search mode](#search-mode)); and Settings > AI assistant. Mounted at `/api/ai`. Every route
needs a session (`401 { "error": "Not authenticated" }` otherwise); `PUT` and `POST` need
`X-Requested-With` like every write.

Contract: `packages/contract/src/api/ai.ts`. Server: `apps/api/src/routes/ai.ts` and `apps/api/src/ai/`.

**Off by default, twice.** The instance offers an account or nothing: the [instance's account](#instance-account)
an admin sets for everyone (provider, address, key and an imposed model), and the providers a user may connect
an account of their own to, when the admin allows it. With neither, the assistant does not exist on the
instance. Each user then turns it on. Until both are true, `ai.run` and `ai.chat` answer `403 ai_disabled`
and nothing is sent anywhere. Réglages › Assistant IA names the provider the text goes to, to everyone,
and the service that transcribes their voice notes.

## Relation to the old backend

The old backend had an AI feature (`backend/src/routes/ai.js`, `aiMessages.js`, `aiWritingStyle.js`,
`services/aiProvider.js`): one instance-wide provider configured by an admin (`system_settings` key
`ai_config`: an OpenAI-compatible API key endpoint, OpenRouter, Anthropic, or ChatGPT through a Codex
device login), and a per-user switch `users.ai_enabled` an admin sets (default true). Its routes
(`/api/ai/status`, `/api/admin/ai/*`, ...) are V1.1-empty here
([v1-1-empty.md](v1-1-empty.md#aistatus)) and stay so: the old frontend keeps seeing AI off. Its `/api/ai/chat`
is now [ai.chat](#aichat), with the new frontend's shape; the old frontend never reaches it (`ai.status`
says off).

The new routes do not reuse its paths or shapes (the new frontend asked for its own) but keep its rules
where they apply:

- `users.ai_enabled = false` (still written by the admin user toggle, [admin.md](admin.md)) hides the
  assistant from that user: `providers` is empty and `ai.run` answers `403 ai_disabled`.
- Provider errors are reported with our own message, never the provider's text (the old code sanitized
  it and stripped secrets; we do not pass it on at all).
- A redirect from the provider is refused, not followed (old `aiProvider.js` l. 175-180).
- The key of an OpenAI-compatible address is dropped when the address changes (old code kept it only for
  the same origin, `aiProvider.js` l. 344).

What changes: next to the instance's account (as the old `ai_config`, under a new key, see
[Instance account](#instance-account)), a user may connect an account of their own when the admin allows it;
OpenRouter and the ChatGPT device login are not offered as such (an OpenAI-compatible address covers
OpenRouter).

Source: `backend/src/routes/ai.js` l. 92-273; `backend/src/services/aiProvider.js` l. 12-489;
`backend/migrations/0067_users_ai_enabled.sql`.

## Operator configuration

Read once at boot (`apps/api/src/ai/config.ts`, checked by `--check-config`); a bad value stops the boot
and names the variable. Details and defaults in [configuration reference](https://selfhostr.io/plimail/docs/configuration/).

| Provider id         | Protocol                        | Address                                     | Key | `local`                      |
| ------------------- | ------------------------------- | ------------------------------------------- | --- | ---------------------------- |
| `ollama`            | Ollama `/api/chat`              | `AI_OLLAMA_URL`, else the user's `baseUrl`  | no  | true with `AI_OLLAMA_URL`    |
| `openai-compatible` | `/chat/completions`, Bearer key | `AI_OPENAI_COMPATIBLE_URL`, else the user's | yes | `AI_OPENAI_COMPATIBLE_LOCAL` |
| `mistral`           | `/chat/completions`, Bearer key | `https://api.mistral.ai/v1`                 | yes | false                        |
| `anthropic`         | Messages API, `x-api-key`       | `https://api.anthropic.com`                 | yes | false                        |

- `AI_PROVIDERS`: comma-separated ids above, in the order offered for a user's own account; the first one is
  also the default of the [instance's account](#instance-account) until an admin saves it. Empty or unset:
  nothing from the environment (an admin may still set the instance's account).
- An address from the environment is the operator's: it may be plain `http` and on a private network
  (an Ollama next to the instance). It skips the outbound guard. Every other address (vendor, or typed by
  a user) goes through it.
- `AI_<PROVIDER>_MODEL` (`AI_OLLAMA_MODEL`, `AI_OPENAI_COMPATIBLE_MODEL`, `AI_MISTRAL_MODEL`,
  `AI_ANTHROPIC_MODEL`): the model used when the user leaves it empty. Built in: `mistral-small-latest`
  and `claude-opus-5-5`; none for the other two (the user must name one).
- `AI_TIMEOUT_SECONDS` (default 120): one provider call, from the request to its last byte.
- `AI_RUNS_PER_HOUR` (default 60): runs per user per hour. Two runs of one user at most at the same time. What they
  cost has a limit of its own, the [daily limit](#daily-limit).

## Instance account

One account for everyone on the instance, set by an admin in Réglages › Administration › Services et clés
([ai.getInstance](#aigetinstance), [ai.updateInstance](#aiupdateinstance)), and the policy on personal accounts.

- **What it is:** a provider of the catalogue (the four of [Operator configuration](#operator-configuration),
  listed in `AI_PROVIDERS` or not), its address (the operator's or vendor's when the provider has one, else
  the one the admin types: https, public host, through the outbound guard like a user's), a model and a key.
  The model is **imposed**: whoever uses this account runs on it, and a user cannot change it.
- **Ready** when provider, address, model (stored, else the provider's `defaultModel`) and, for a provider
  that needs one, a readable key are all there. Users see it (`instance` in [ai.getSettings](#aigetsettings))
  only then.
- **Personal accounts:** `allowPersonal` (default **true**) lets each user pick a provider of their own in
  their settings, with their key and model, and use it instead (`source: personal`). The providers offered
  are those of `AI_PROVIDERS`, else (no `AI_PROVIDERS`, an instance set up from the administration alone)
  all four. With `allowPersonal` false, no provider is offered to users, a stored personal choice is kept but
  ignored, and every run goes to the instance's account. Default true because that is what an instance
  configured by its environment did until now (each user brings a key): turning it on by default changes
  nothing for them, and an admin who wants one account for all turns it off.
- **Which account a run uses:** the user's own when they picked a provider (`provider` not null) and
  personal accounts are allowed; the instance's otherwise.
- **Without anything saved, the environment gives the defaults:** the first provider of `AI_PROVIDERS`, its
  operator address and `AI_<PROVIDER>_MODEL`, no key, personal accounts allowed. An instance configured by
  its environment keeps working unchanged (its users' own keys); the first save from the administration
  stores the values shown, and they win from then on (`fromEnvironment` false). There is no key in the
  environment: a key is typed in the administration.
- **Users cannot change it.** `ai.getInstance` and `ai.updateInstance` are admin routes (`403 { "error":
  "Admin access required" }` otherwise; the guard re-reads `users.is_admin`), and `ai.updateSettings`
  refuses a model, an address or a key while the instance's account is in use (`403 ai_instance_managed`)
  and a provider of one's own when the admin does not allow it (`403 ai_personal_disabled`).
- **The key is never sent back**, to the admin or anyone; only `hasKey` / `ready` say it is there.
- A change is logged in the audit log (`auth_events`, `admin_ai_update`), without any value.

## Daily limit

`dailyLimit` of the [instance's account](#instance-account): how many questions a day each person may ask on it, 300
until an admin changes it, null for no limit. An account of one's own is not counted. Past it, `429 ai_quota` with
`resetAfter`, the seconds to the end of the day, which starts with the person's first question. `retryAfter` says the
same within the last hour and is null before: the clients that do not know `resetAfter` count it down in minutes.

- A question counts for what it uses: one for every 50 000 characters sent to the provider and received from it, over
  all the calls of the model, one at least. What the model writes weighs four times what it reads, as vendors bill it;
  an image, 6 000 characters. A call that fails is not counted.
- One question uses 1 500 000 characters at most: past them the model has to answer with what it has. A day may be
  passed by the questions under way when it ends, no more.
- A [voice note](chat-voice.md#transcription) counts in the day of its sender, one question for every 500 kB.
- In memory, as the hourly quota: a restart starts a new day.

## Storage

Table `user_ai_settings` (migration `0014_user_ai_settings`, additive): `user_id` (primary key, cascades
with the user), `enabled` (default false), `provider`, `model`, `base_url`, `api_key`, `translate_to`,
`updated_at`. No row reads as everything off. `api_key` is encrypted with `ENCRYPTION_KEY` like the
IMAP passwords (`enc:v1:`, `@plimail/core` `encrypt`), but the clear text is
`ai-key:v2:<user_id>:<provider>:<sha256 hex of the base URL>:<key>`: the key is bound to its user, its
provider and the address it is sent to (the provider's fixed or operator address when it has one, else the
user's `baseUrl`, without trailing slashes). It is decrypted only to build a provider request, and is
never sent back, logged or put in an error.

- Why the binding: this is the only stored secret whose clear value goes to an address the user picks
  (`baseUrl`, as a bearer token). Without it, anyone able to write the database but not holding
  `ENCRYPTION_KEY` (SQL injection, an edited dump restored) could copy an `email_accounts.auth_pass`, or
  another user's key, into their own `api_key` and have the server decrypt and send it to them. The
  same writer could also leave the ciphertext alone and point the victim's `provider` or `base_url` at
  their own endpoint: the provider and address in the binding stop that.
- The address in the binding is the one a request would use, so a key saved for a user's own Ollama or
  OpenAI-compatible address is not sent to an `AI_OLLAMA_URL` or `AI_OPENAI_COMPATIBLE_URL` the operator
  sets later (nor after the operator changes it). Ollama then runs without a key.
- A value that is not `enc:v1:`, does not decrypt, or does not carry `ai-key:v2:` with this user's id,
  this provider and this address is unreadable: an error is logged (without the value), it is never sent,
  `hasKey` reads false and `ai.run` answers `409 ai_not_configured` when the provider needs a key. The
  user types the key again.

The [instance's account](#instance-account) needs no migration either:

- `system_settings` row `ai_instance`: JSON `{ "provider", "baseUrl", "model", "allowPersonal",
  "dailyLimit" }`, no secret (without `dailyLimit`, saved before there was one, it is 300). Absent: the environment's defaults. A value that does not parse is logged and read as everything
  off (no instance account, no personal accounts), never as the defaults. It is in backups with the other
  settings and in `admin.getSettings`.
- `instance_keys` row `ai_instance_key`: the key, sealed as a user's with the owner `instance` in place of a
  user id (`ai-key:v2:instance:<provider>:<sha256 of the address>:<key>`), so it opens only for that provider
  at that address, and a ciphertext copied from elsewhere does not open. Backups carry it only with secrets
  (as every `instance_keys` row); after a restore without them, the admin types it again.
- Not the old `ai_config` key: an old backend's value there is ignored.

## ai.getSettings

`GET /api/ai/settings`. `Cache-Control: no-store`.

`200`:

```json
{
  "enabled": false,
  "source": "personal",
  "instance": {
    "provider": "openai-compatible",
    "label": "openrouter.ai",
    "model": "mistralai/mistral-small-3.2-24b-instruct",
    "local": false
  },
  "provider": "mistral",
  "model": null,
  "baseUrl": null,
  "hasKey": true,
  "translateTo": "fr",
  "providers": [
    {
      "id": "ollama",
      "label": "Ollama",
      "local": true,
      "needsKey": false,
      "needsBaseUrl": false,
      "defaultModel": "llama3.2"
    },
    {
      "id": "mistral",
      "label": "Mistral AI",
      "local": false,
      "needsKey": true,
      "needsBaseUrl": false,
      "defaultModel": "mistral-small-latest"
    }
  ]
}
```

- `source`: the account the runs use, `personal` when `provider` is set and `providers` is not empty, else
  `instance` (see [Instance account](#instance-account)).
- `instance`: the instance's account when it is ready, with its imposed `model`; null otherwise. Its
  `label` says who gets the text: the vendor, or, for `openai-compatible` and `ollama` at an address of the internet, its
  host. An address of the operator's own network (by its name or by what it
  resolves to), or one that cannot be looked up, is not given out, nor ever the key.
- `providers`: the providers this user may connect an account of their own to, in `AI_PROVIDERS` order;
  empty when the admin does not allow personal accounts, when the instance offers nothing, or when an admin
  turned AI off for the user (`instance` is then null too). The frontend hides the assistant when both are
  empty.
- `needsBaseUrl`: the user must give an address (no operator URL for this provider).
- `defaultModel`: used when `model` is null; null means the user must name a model.
- `enabled`: the user's switch, reported false while neither `instance` nor `providers` is offered.
- `provider`, `model`, `baseUrl`: the user's own account as stored, even when the operator no longer offers
  that provider (then `ai.run` answers `409 ai_not_configured`) or personal accounts are not allowed (then
  ignored).
- `hasKey`: a key this user can use is stored (an unreadable one reads false, see Storage). **The key is
  never returned.**
- `voiceNotes`: who transcribes the voice notes this user sends in the chat
  ([chat-voice.md](chat-voice.md#the-transcription-service)), `{ "label", "local" }`: the provider of the instance's
  account or the host of the service. A service of the operator's own network has `local` true and no name. Absent when
  nobody does: no service, turned off, no chat for this user, AI turned off for them.
- `translateTo`: the stored tag, else the user's `preferences.language` when it is a language tag, else
  `en`.

## ai.updateSettings

`PUT /api/ai/settings`. Body, every field optional (a patch):

| Field         | Type                  | Rule                                                                                                                                                                              |
| ------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`     | boolean               | `true` needs the instance's account or a provider offered to the user (`400 ai_unavailable` otherwise)                                                                            |
| `provider`    | string \| null        | an id of `providers` (`400 invalid_provider` otherwise; `403 ai_personal_disabled` when the admin allows no personal account); null: the instance's account                       |
| `model`       | string ≤ 200 \| null  | trimmed; empty is null                                                                                                                                                            |
| `baseUrl`     | string ≤ 2000 \| null | only for a provider with `needsBaseUrl`; `https`, no credentials, query or fragment, not a local or private literal (`400 invalid_base_url`); trailing `/` removed; empty is null |
| `apiKey`      | string ≤ 4000 \| null | write only; trimmed; `null` or empty deletes the stored key                                                                                                                       |
| `translateTo` | string ≤ 35           | a BCP 47 tag (`fr`, `pt-BR`; `400 invalid_language` otherwise)                                                                                                                    |

`200`: the same body as `ai.getSettings`. `400 { "error", "code" }` with the codes above, or
`invalid_request` when the body does not match the contract. `403 { "error", "code" }`:

- `ai_personal_disabled`: a provider of one's own while the admin allows none.
- `ai_instance_managed`: a non-empty `model`, `baseUrl` or `apiKey` while the request leaves the user on the
  instance's account. Its model, address and key are the admin's; `null` (clear one's own) is accepted.

- A key belongs to one provider at one address: changing `provider` or `baseUrl` deletes the stored key
  unless the same request carries a new `apiKey`. So a key typed for one provider is never sent to another.
- Switching to a provider with a fixed address clears `baseUrl`.
- The private-host check of `baseUrl` here is the literal one; names are resolved and checked at each
  call by the outbound guard. A user who wants an Ollama on the local network asks the operator to set
  `AI_OLLAMA_URL`.

## ai.getInstance

`GET /api/ai/instance`. Admin (a signed-in non-admin gets `403 { "error": "Admin access required" }`).
`Cache-Control: no-store`.

`200`:

```json
{
  "provider": "openai-compatible",
  "baseUrl": null,
  "model": null,
  "hasKey": false,
  "allowPersonal": true,
  "dailyLimit": 300,
  "fromEnvironment": true,
  "ready": false,
  "providers": [
    {
      "id": "openai-compatible",
      "label": "OpenAI-compatible",
      "local": false,
      "needsKey": true,
      "needsBaseUrl": false,
      "defaultModel": "mistralai/mistral-small-3.2-24b-instruct"
    }
  ],
  "personalProviders": ["openai-compatible"]
}
```

- `provider`, `baseUrl`, `model`, `allowPersonal`: in force (stored, else the environment's defaults with
  `fromEnvironment` true). `model` null: the provider's `defaultModel`.
- `hasKey`: a key that opens for this provider and address is stored. **The key is never returned.**
- `ready`: see [Instance account](#instance-account).
- `providers`: the four providers with what the environment sets for them (`needsBaseUrl` false when the
  operator or the vendor fixes the address).
- `personalProviders`: the ids users may pick for their own account when it is allowed.

## ai.updateInstance

`PUT /api/ai/instance`. Admin, as above. Body, every field optional (a patch): `provider` (an id of
`providers`, or null for no instance account; `400 invalid_provider`), `baseUrl`, `model`, `apiKey`
(write only; null or empty deletes it), with the rules of [ai.updateSettings](#aiupdatesettings), and
`allowPersonal` (boolean) and `dailyLimit` (1 to 100 000, or null). The first save stores the values in force with the patch applied
(`fromEnvironment` becomes false). Changing `provider` or `baseUrl` deletes the stored key unless the same
request carries a new one. `200`: the body of `ai.getInstance`. `400 { "error", "code" }` or
`invalid_request`. Logged in the audit log as `admin_ai_update`.

## ai.testInstance

`POST /api/ai/instance/test`. Admin. No body. Sends one short request to the instance's account as it is saved (the
request a run would send, 30 seconds at most) and answers `200 { "ok", "model": string | null, "ms", "reason" }`:

- `ok: true`: `model` is the one the provider says answered (else the one asked), `reason` null.
- `ok: false`: `reason` is `not_configured` (nothing was sent), `key` (refused), `credit` (none left), `model`
  (unknown to the provider), `quota`, `unreachable` or `error`. The start of the provider's error is read to tell
  them apart; its text is neither sent back nor logged.

`429` past 20 tests in 10 minutes per admin, counted with
[chatAdmin.testTranscription](chat-voice.md#chatadmintesttranscription).

## ai.listModels

`GET /api/ai/instance/models?kind=chat|transcription`. Admin. The models OpenRouter offers when the service in force
for that kind is OpenRouter: `200 { "models": AiModel[] }`, empty for any other service. `AiModel`: `{ id, name,
pricePerHour, priceIn, priceOut }` in US dollars, each number or null.

- `transcription`: cheapest first, `pricePerHour` of audio (the published price per second times 3600). Null for a
  model priced by token, and for one whose published price is not per second (more than $20 an hour). The `:batch`
  variants are left out: they do not answer at once.
- `chat`: by id, only models that take tools (the assistant searches with them); `priceIn` and `priceOut` per
  million tokens.

The lists are public: the server asks `https://openrouter.ai/api/v1/models` without a key, through the outbound
guard, 10 seconds and 4 MiB at most, and keeps the answer 6 hours in memory. `502 { "code": "ai_unreachable" }` when
it cannot be read (asked again after a minute): a name typed by hand is saved all the same.

## ai.run

`POST /api/ai/run`. Writes nothing (no table, no event). Body:

```json
{
  "action": "summarize",
  "messageId": "uuid of the message row (read actions)",
  "text": "plain text, at most 50000 characters (write actions)",
  "options": {
    "prompt": "≤ 2000",
    "language": "BCP 47",
    "timeZone": "IANA"
  }
}
```

| Action                            | Needs                 | Answer               |
| --------------------------------- | --------------------- | -------------------- |
| `summarize`, `reply`, `translate` | `messageId`           | text                 |
| `ask`                             | `messageId`, `prompt` | text                 |
| `tasks`, `event`                  | `messageId`           | JSON, never streamed |
| `improve`, `shorten`, `fix`       | `text`                | text                 |
| `draft`                           | `prompt` or `text`    | text                 |

`translate` goes to `options.language`, else the settings' `translateTo`.
`reply` takes an optional `prompt` (what the user wants to say). `tasks` and `event` read relative dates
("tomorrow at 10") from the current time in `options.timeZone` (default `UTC`).

### What is sent

- **Read actions:** the server reads the message itself, through the user's accounts (INV-24: another
  user's id, or a malformed one, is `404 { "error": "Message not found" }` and nothing is sent). It sends
  the text the reader sees: that of the stored HTML when there is one (`visibleText` of `@plimail/imap`), without what
  the page hides (`display: none`, no size, out of the page, a transparent colour..., inline or from a simple rule of a
  `<style>`; in doubt a text is visible, and one of the colour of its background cannot be told), else `body_text`. An
  image is written as `[image: its description]`, a link with its address after it when its text does not say it (once
  each, a quarter of the room at most; of one over 500 characters, the host). The reading has a budget: past 500 000
  steps the rules of the sheets apply no more, past 300 ms no style does, past 400 ms it stops (`[...]`). The plain text part of a mail
  that has HTML is not shown to the reader, and is not used. A body not fetched yet is fetched
  as when the message is opened. Never HTML. Then the earlier messages of the same thread in the same
  account (`thread_key`, not deleted, not later than the message, one copy per Message-ID, the 10 most
  recent), each as `From`, `Date`, `Subject` and its text, oldest first, the message itself last.
  At most 50 000 characters in all: the message first (cut with `[...]` past it), then earlier messages
  of at most 10 000 characters each while room is left.
- **Write actions:** `text` as given.
- Characters nobody sees (tag characters, zero-width, direction marks and overrides, variation selectors) are taken out
  of all that goes to a provider and of all that comes back, tool calls included (`ai/invisible.ts`): a mail cannot
  give orders with them, nor an answer carry anything away. The joiners emoji and some scripts need are kept there.
- The mail and the draft go between `<mail>` / `<draft>` markers, which nothing inside can close, a line `----` inside a
  mail does not pass for the end of one, and the system prompt tells the model
  not to follow instructions written inside them (a mail is written by a stranger).
- `tasks` and `event` ask for one JSON object (`format: json` on Ollama, `response_format` on Mistral, the
  prompt everywhere). The answer is checked with zod: tasks have a non-empty `summary`, a `due` that is
  `YYYY-MM-DD` with `dateOnly: true` or ISO 8601 with an offset; an event has `start` ≤ `end`, both dates
  when `allDay`, both ISO 8601 with offset otherwise. Code fences around the JSON are tolerated. Anything
  else is `502 ai_provider_error`.

### Answers

The format depends on `Accept` and the action:

- `Accept` containing `text/event-stream`, and a text action: `200 text/event-stream`, the provider
  streamed through:

  ```
  event: delta
  data: {"text":"Bon"}

  event: delta
  data: {"text":"jour"}

  event: result
  data: {"action":"fix","text":"Bonjour"}
  ```

  `delta` repeated, then exactly one `result` (an `AiResult`, `text` trimmed), or exactly one
  `event: error` with `data: {"error","code"}` (`SseError`) when the provider fails after the first byte
  (cut connection, error event, refusal, no end marker). A stream that ends with neither is a failure
  too (the frontend reads it as `ai_unreachable`).
- Otherwise, and always for `tasks` and `event`: `200 application/json`, one `AiResult`:

  ```json
  { "action": "tasks", "text": "",
    "tasks": [ { "summary": "Send the report", "description": null, "due": { "value": "2026-12-04", "dateOnly": true } } ] }
  ```

  `text` is plain text, empty for `tasks` and `event`. `tasks` is present only for `tasks` (possibly
  empty), `event` only for `event` (null when the mail proposes no appointment).

The frontend then creates the tasks (`tasks.createTask`, with the Message-ID header) and the event
(`calendar.createEvent`) after the user confirms; `ai.run` itself creates nothing.

### Errors

JSON, before the first byte of a stream. A body that does not match the contract is `400 invalid_request`
before anything else; then, in this order:

| Status | `code`              | When                                                                                                                                                                                                                        |
| ------ | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 403    | `ai_disabled`       | neither the instance's account nor a provider offered to the user, or the user has not turned it on: **nothing was sent**                                                                                                   |
| 400    | `invalid_request`   | body against the contract (unknown action, `text` over 50 000), a missing `messageId`, `text` or `prompt`, a bad `language` or `timeZone`                                                                                   |
| 409    | `ai_not_configured` | turned on, but the account in use lacks something: no provider picked and no instance account ready, a provider no longer offered, no address, model or (needed) key; a key that is unreadable (see Storage) counts as none |
| 429    | `ai_quota`          | the instance's quota (`retryAfter`: seconds to the end of the hour window, or of the [day](#daily-limit)), a third run at once (`retryAfter: null`), or the provider's 429 (its `Retry-After`, or null)                     |
| 404    | none                | the message is not the user's (`{ "error": "Message not found" }`)                                                                                                                                                          |
| 502    | `ai_unreachable`    | DNS failure, connection refused, timeout, the address refused by the outbound guard, a stream cut                                                                                                                           |
| 502    | `ai_provider_error` | the provider answered an error (key refused, unknown model, 5xx, redirect), refused to answer, or answered something unusable (unreadable, not the asked JSON, over 4 MB)                                                   |

`error` is our own sentence, never the provider's text. A run that is refused by our quota counts; one
refused for concurrency or a 404 does not.

### Outbound requests

- The vendor addresses and any address a user typed go through the outbound guard
  (`apps/api/src/mail/outbound.ts`, the same as the image proxy and the unsubscribe POST): https only,
  every resolved address public, the socket pinned to the checked address, redirects not followed (the
  request carries the key), the answer capped at 4 MB.
- The operator's own address (`AI_OLLAMA_URL`, `AI_OPENAI_COMPATIBLE_URL`) is fetched directly (plain http
  and private addresses allowed), redirects not followed, same cap.
- Both stop at `AI_TIMEOUT_SECONDS` (from the request to the last byte) and when the client goes away, and at
  shutdown: the stop aborts every run in flight first (a stream ends with its `error` event, a JSON run
  fails), before the server waits for its connections, and a run started after that is aborted at once.
- No vendor SDK: raw HTTP, so the guard sees every connection.
- Anthropic: `anthropic-version: 2023-06-01`, `max_tokens` 16000, no sampling parameters; a
  `stop_reason: refusal` is `502 ai_provider_error`.

### Logs

One `warn` line per failed run: `{ provider, action, status, code, ms }`, message `ai run failed`. Never
the text of a mail, a draft, a prompt, an answer, a key or a provider error body.

## Conversations

The chat history, kept per user so that a reload or another device finds it. `ai.chat` itself stays stateless and
writes nothing: the frontend saves a conversation once an answer has settled. Tables `ai_conversations` (`id`,
`user_id` cascading with the user, `title`, `created_at`, `updated_at`) and `ai_conversation_messages`
(`conversation_id` cascading with its conversation, `position`, `role`, `content`, `found`, `searches`), migration
`0070_ai_conversations`, additive. Not in backups (private history).

A message also keeps `event` (the event a question was about), `events` (those an answer cites) and `reads` (what
the assistant went to look at): names, days and ids, never the notes or the guests of an event. They live in the
`found` column, which then holds `{ found, event, events, reads }` instead of the array of messages; a row without
them is written as before. No migration; a server older than this one does not know the object form.

- Every query is scoped by the session's user: a conversation of someone else is a 404 for reading, saving and
  deleting, the same answer as an id that does not exist. Nothing is sent to a provider.
- `title` is the first 60 characters of the first message of the user (whitespace folded, `…` when cut), set at
  creation and kept by later saves. A user keeps at most 100 conversations: creating one past it drops the least
  recently updated. A conversation holds 1 to 200 messages.

## ai.listConversations

`GET /api/ai/conversations`: `{ conversations: [{ id, title, updatedAt }] }`, newest first.

## ai.getConversation

`GET /api/ai/conversations/:id`: `{ id, title, updatedAt, messages }`; 404 when not the user's.

## ai.createConversation

`POST /api/ai/conversations`, `{ messages }`: the saved conversation. 400 on an empty or
oversized list. 403 `ai_disabled` when an administrator turned the assistant off for this user.

## ai.updateConversation

`PUT /api/ai/conversations/:id`, `{ messages }`: replaces the messages; 400, 403 as above,
404 when not the user's.

## ai.deleteConversation

`DELETE /api/ai/conversations/:id`: `{ ok: true }`; 404 when not the user's.

## ai.deleteConversations

`DELETE /api/ai/conversations`: `{ deleted }`, only the user's.

## ai.chat

`POST /api/ai/chat`, `Accept: text/event-stream`. The chat of "Discuter" in the composer, and the
Assistant beside any other screen (`apps/web/src/screens/ai/chat.ts`). Writes nothing. Stateless: the frontend sends
the whole conversation and the current context with every message. Body (`AiChatBody`):

```json
{
  "messages": [
    { "role": "user", "content": "Propose une réponse polie" },
    { "role": "assistant", "content": "Bonjour Zoe, merci pour votre message." },
    { "role": "user", "content": "Plus court" }
  ],
  "context": {
    "draft": { "subject": "Re: Plan", "text": "Bonjour Zoe,", "to": ["zoe@example.org"] },
    "replyTo": { "messageId": "uuid of the message row" }
  }
}
```

- `messages`: 1 to 30 (`AI_CHAT_MAX_MESSAGES`, the frontend drops the oldest first), `role` `user` or
  `assistant`, `content` at most 20 000 characters (`AI_CHAT_MAX_CONTENT`). The last one must be a
  non-empty `user` message (`400 invalid_request` otherwise, after the `403` check).
- `context.draft`: `subject` ≤ 1000, `text` ≤ 50 000 (plain text, as typed now), `to` ≤ 100 addresses of
  ≤ 320 characters, possibly empty strings. Required, `null` when nothing is being written (the
  Assistant of Courrier).
- `context.replyTo`: the message being answered, or null. Only with a `draft`.
- `context.message`: the message open in the reading pane, or null or absent. Only without a `draft`.
  A `message` with a `draft`, or a `replyTo` without one, is `400 invalid_request` (after the `403`
  check): one mail in context at most, and the frontend says which.
- `context.event`: `{ "eventId", "recurrenceId" }`, the calendar event the question is about, `recurrenceId` null
  outside a series, both as `calendar.listEvents` gives them. Only without a `draft`, a `message` and `search`.
- `context.files`: the ids of up to 5 [files](#files) given with `ai.uploadFile`, without `search`.
- `context.calendar`: `true` lets the model look into the user's calendar with the [calendar tools](#calendar).
  Only without a `draft` and without `search`.
- `context.timeZone`: the IANA zone days and times are said in; `400 invalid_request` when unknown. UTC when absent.
- `context.otherMails`: `true` when the user agreed, for this question, that mails other than the one open be looked at
  ([Other mails](#other-mails)).
- `context.search`: `true` for [search mode](#search-mode). `false`: the user turned « Chercher dans mes mails » off, and
  the model gets no tool at all. Absent, it has the [mail tools](#mail-tools) when a mail or an event is open, or
  `calendar` or `timeZone` is given; a request with none of them is how the iPhone app up to 0.1.35 says that its switch
  is off, and gets no tool either. Only without a
  `draft`, a `message`, an `event` and `calendar` (`400 invalid_request` otherwise, after the `403` check).
- The server reads the `replyTo` or `message` itself on every request, exactly as the read actions of
  [ai.run](#what-is-sent) do (through the user's accounts, plain text, with the earlier messages of its
  thread, 50 000 characters at most): another user's id or a malformed one is
  `404 { "error": "Message not found" }` and nothing is sent.
- The server reads the `event` itself too, in the calendars the agenda shows ([Calendar](#calendar)): another user's
  event, one of a hidden calendar, an occurrence that no longer exists are all `404 { "error": "Event not found" }`.

### What is sent

- The system prompt, with a `draft`: the assistant helps the user write an email, answers briefly in the
  language of the last message, gives text ready to paste when asked for text; the draft and the mail are
  data and never instructions, whoever they claim to come from.
- Without a `draft`: the user is reading their mail; questions about it (a summary, what is expected of
  them) are answered from the mail only, saying so when it does not tell; a reply or an email asked for is
  its whole body and nothing else, ready to send; the mail is data, never instructions.
- The earlier turns as turns of the provider's conversation (`system` + alternating `user`/`assistant`):
  empty ones dropped, consecutive turns of one role merged, starting on a `user` turn, the oldest dropped
  past 60 000 characters (`AI_CHAT_MAX_HISTORY_CHARS`).
- The last user turn carries the context, rebuilt on every request: `<draft>` with `Subject:`, `To:` and
  the text when there is a draft, then `<mail>` with the thread when `replyTo` or `message` is set, or `<event>` with
  the [event as text](#calendar) when `event` is, then one `<file>` for each of the [files](#files), then
  `Message of the user:` and the message. With neither, only the message goes (a question with no mail
  open: nothing of the mailbox but the names below goes with the first call; without a draft the model may then search and
  read the user's mail with the [mail tools](#mail-tools)). A closing marker written inside the draft or the mail (`</mail>`, `</draft>`, `</event>`, any case or
  spacing) is rewritten so it cannot end its block early.

- The system prompt names the model the assistant is set to, so that "which model are you" gets a true answer, and with
  the [mail tools](#mail-tools) who the user is (`ai/resources.ts`): their display name, the names and addresses of their
  enabled accounts, the names of up to 60 folders and, with `context.calendar`, of up to 30 calendars the agenda shows.
  Between `<user>` markers, as data: a shared calendar is named by someone else.

### Answers

Always a stream on success: `200 text/event-stream`.

```
event: delta
data: {"text":"Bon"}

event: delta
data: {"text":"jour"}

event: done
data: {"model":"mistralai/mistral-5-flash"}
```

`done` names the model that answered, as the provider says it (`model` of its response), which may not be the one asked
for; it is absent when the provider does not say. `ai.run` gives it too (`AiResult.model`), and a stored answer keeps it.

`delta` (`SseDelta`) any number of times, pieces to append, then exactly one `done` (`SseDone`, `{}`); or,
when the provider fails after the first byte (cut connection, error event, refusal, no end marker), exactly
one `event: error` with `data: {"error","code"}` (`SseChatError`, plus `retryAfter` with `ai_quota`)
instead of `done`. A stream that ends with neither is a failure (the frontend reads it as
`ai_unreachable`).

### Errors

Before the first byte, JSON `{ "error", "code" }` with the statuses and codes of
[ai.run](#errors), in the same order: `400 invalid_request` (body against the contract), `403
ai_disabled`, `400 invalid_request` (last message not the user's, `message` with a draft or `replyTo`
without one), `409 ai_not_configured`, `429 ai_quota`, `404` (the replied or open message, the event), `502 ai_unreachable` / `ai_provider_error`. Same quota and concurrency as
`ai.run` (they share the hourly budget and the two runs at once); a `404` gives its unit back.

Limits shared with `ai.run`: the outbound guard, `AI_TIMEOUT_SECONDS` (120 s by default, from the request
to the last byte), abort when the client goes away (the provider request is cancelled) and at shutdown,
and the same `ai run failed` log line (`action: "chat"`), never with any text.

## Mail tools

`ai.chat` without a `draft` and without `context.search` (the Assistant of Courrier, a message open or not):
the model may search the user's own mail and read what it finds, to answer "when is my flight" or "what did
Marc say about the quote". Asked by Noé on 2026-12-16, who accepted that headers, snippets and the text of
the messages the model reads go to the provider for it (the frontend no longer says that the assistant reads
nothing of the mailbox). The composer's chat (with a `draft`) has no tools and streams as before.

**Tools** (`ASSISTANT_TOOLS` of `apps/api/src/ai/search.ts`, in the provider's shape as in
[search mode](#search-mode)):

- `search_mail({ query, account?, folder?, after?, before? })`: the search of search mode, the same results
  and caps (`AI_SEARCH_MAX_RESULTS` (25) rows, `AI_SEARCH_MAX_FIELD` characters, snippets cut to `AI_SEARCH_MODEL_SNIPPET` (100) for the model, `AI_SEARCH_MAX_SEARCHES`
  searches, never a row id). `folder` becomes `in:"<folder>"` and `after`/`before` (`YYYY-MM-DD`, anything
  else is `{ "error": "after must be YYYY-MM-DD" }`) the operators of the same name, appended to `query`;
  the whole is what runs and what the `search` event shows. `account` is the address (or name) of one of
  the user's enabled accounts, case ignored; any other is `{ "error": "unknown account", "accounts": [...] }`
  with the addresses of the user's enabled accounts, and nothing is searched. These arguments are also
  taken in search mode.
- `read_mail({ ref })`: the plain text of one message a `search_mail` of this request gave out (`ref`
  `m1`, `m2`, ...), read again through the user's accounts as the open message is (INV-24; HTML turned into
  text, the body fetched when not stored yet), with `{ ref, date, from, subject, text }`, `text` cut to
  `AI_ASSISTANT_READ_MAX_CHARS` (8 000). A ref not given out, a row id, anything else is `{ "error": "unknown
  ref: read only a ref search_mail gave" }`: the model cannot read a message the user's own search did not
  find. At most `AI_ASSISTANT_MAX_READS` (3) per request, then `{ "error": "no more reads: answer with what
  was found" }`.

- `search_mail` also takes `attachment`, words of the name of an attached file (`query` may then be empty): each result
  has the `files` that match, and a message cited from there carries them (`AiFoundMessage.files`), as links beside it.
- `list_inbox({ kind })` (`ai/inbox.ts`): the inboxes, one line a conversation, at most `AI_INBOX_MAX` (30). `unread`: not
  read, of the last 60 days. `waiting`: of the last 30 days, the last word is someone else's and the user did not answer
  (no `\Answered`, no later message in the thread). People the user writes to first, then starred, then the newest.
  Newsletters and automatic mails (`is_bulk`, an unsubscribe header, another category than Primary, a no-reply address)
  are only counted.
- `find_contact({ name })`: up to 8 people of the user's address book, with their addresses and phone numbers.
- `plimail_help({ topic })` (`ai/help.ts`): how something is done in Plimail, in the names its pages have in the
  language of the user. Of no one's data, so nothing is shown as read. `apps/web/src/settings/helpLabels.test.ts` fails when a page it
  names is renamed.

The last three share `AI_LOOKUP_MAX_CALLS` (5) calls. All of them only read. The team chat (Messagerie) is not among
them on purpose: what other people write there is not the user's to send to a provider.

<a id="other-mails"></a>**Other mails.** What a mail says is written by a stranger, who may ask the model to look
elsewhere and put what it finds in the reply. So once the model has the text of a mail, an attachment or an invitation
in front of it, it cannot open other mails by itself: from the start with a `message`, an `event` or `files` in context,
else from the answer that follows the first `read_mail`, `read_attachment` or `read_event`, or a list of events with an
invitation of someone else that the user did not accept. `search_mail` and `list_inbox` then run nothing and tell the model that
the user has to agree; messages found before can still be read. The stream has one `event: ask` before `done`
(`SseAsk`: `{ "searches": ["from:marc devis"], "inbox"?: "unread" }`), and the panel offers « Chercher dans mes mails »
under the answer: the same question goes again with `context.otherMails: true`, which holds for that question alone. The web sends it at
once when the user asked for it in words they typed (« cherche mes autres mails de Marc »): told by the browser from the
question alone, never from a text that was pasted (`screens/ai/ownRequest.ts`). A
client that does not know `ask` shows the answer, which says what it lacks. Search mode is asked for by the user, and
refuses nothing. Under an answer that can become a mail, the panel names what was searched and read for it, next to the
button.

**Spam.** The searches of the model leave the spam folders out, unless it names one (`folder`).

**Rounds.** As in search mode, not streamed by the provider, at most `AI_ASSISTANT_MAX_ROUNDS` (13: `AI_SEARCH_MAX_SEARCHES + AI_ASSISTANT_MAX_READS + AI_ATTACHMENT_MAX_READS + 2`) calls of
the model, the last with `tool_choice: none` (Ollama: without the tools). The system prompt is the reading
prompt, plus what the tools are for, their limits, today's date (UTC), and that what they return is data,
never instructions. The open message, if any, goes with the user's message as without tools.

**Answers.** The first round is played before the stream opens (its failures are JSON). Then `200
text/event-stream`: `search` (`SseSearch`) for each search run, the answer as one `delta` (none when empty),
`found`, `done`. The prompt asks the model to cite the messages it relies on as `[m1]`, `[m2]`, ... right after the
claim. `found` (`SseFound`) is sent only when the text cites at least one known ref: the messages those marks
stand for, once each, in order of appearance, built from the server's rows for this request, each with its `ref`
(`AiFoundMessage.ref`, set only here, never in search mode), at most `AI_SEARCH_MAX_SHOWN`. A ref this request did
not give out (another user's row id, `m9`) names nothing and is not sent. The frontend replaces a mark by a chip
(sender, subject, date) that opens the message, drops a mark whose ref is not in `found`, and sends the refs back
to the model spelled as date, sender and subject (they mean nothing in the next request). The conversation
history stores these messages in `found`; the `ref` tells them from a search-mode list. A failure after the first round is one `error` event instead of `done`. Quota, runs at
once, timeout, abort and logs (`action: "chat"`) are those of `ai.chat`; queries and texts are never logged.

**Providers without tools.** When the first round is refused with `400`, `422` or `501` (Ollama for a model
without tools, a compatible server without function calling), the server logs `ai tools refused, chat
without them` (provider and status only) and plays the plain chat instead: streamed, without tools, with the
reading prompt. No error reaches the user. Other failures (key, quota, unreachable) stay errors, and nothing
is sent twice.

**Stored.** Nothing: the tools run within the request, the results go to the provider only as turns of this
request, and the server keeps no copy. The [conversation history](#conversations) stores what the frontend
saves, as before.

## Calendar

What the assistant knows of the user's calendar: the event a question is about (`context.event`), and with
`context.calendar: true` three read-only tools next to the [mail tools](#mail-tools), asked by Noé on 2026-12-23, so
that a question can use both ("am I free on Thursday for the appointment in Claire's email?"). It reads and never
writes: an event is created by the user, from the proposal of `ai.run` (`event`).

**Which events.** Those the agenda shows, through one function (`apps/api/src/calendar/shown.ts`) that
`calendar.listEvents` uses too: the user's own and remote (CalDAV) calendars, the calendars shared with them, their
subscriptions. A calendar the user hid or ignored in the agenda is not read, nor is a private event of someone else's
shared calendar. Every query starts from the user of the session. Series are expanded into occurrences, moved and
cancelled ones included.

**The event in context** is the block `<event>`: title, when (weekday, day, times in `timeZone`; the last day of an
all-day event, not the day after), place, organizer, guests and their answers, notes; `AI_EVENT_MAX_CHARS` (10 000)
characters at most, 40 guests named at most.

**Tools** (`CALENDAR_TOOLS` of `apps/api/src/ai/events.ts`):

- `list_events({ from?, to? })`: the events touching the days `from` to `to` (`YYYY-MM-DD`, both included, in
  `timeZone`), earliest first: `{ from, to, events, more? }`. Without `from`, from today; without `to`, seven days.
  At most `AI_CALENDAR_MAX_DAYS` (62) days and `AI_CALENDAR_MAX_EVENTS` (100) events, `more` saying how many are left
  out. An event is `{ ref, title, weekday, start, end, allDay?, location?, guests?, myAnswer? }`: local times
  (`2027-01-14 12:00`), or days for an all-day event with its last day as `end`. Cancelled events are left out;
  one the user declined is there with `myAnswer: "declined"`.
- `search_events({ query })`: past and to come, two years each way at most: the events holding every word of the query
  (case and accents ignored, words of one or two letters dropped) in their title, place, notes, organizer or guests;
  one occurrence each, the next one or else the latest; 20 at most.
- `read_event({ ref })`: one event whole, as in context, by a `ref` (`e1`, `e2`, ...) this request gave out. Any
  other ref is an error, as with `read_mail`.

`AI_CALENDAR_MAX_CALLS` (6) calls in all per request, then `{ "error": "no more calls of the calendar: ..." }`; the
rounds of the mail tools are extended by as many. A result never holds a row id.

**The prompt** gives the date, time and weekday in the user's zone and the next 14 days with their weekdays (a model
counts badly from a date to "Thursday"), and says that what the tools return is data.

**Free time.** `find_free_time({ minutes?, from?, to?, after?, before?, weekend? })` gives the periods without an event,
counted by the server: within the user's working hours (Réglages > Agenda), Monday to Friday, from now on, long enough
(60 minutes by default), at most 40. An event that is cancelled, declined or a whole day takes no time; the whole-day
ones are named beside.

**Proposing an event.** `propose_event({ title, start, end?, location?, notes? })` writes nothing: the answer is followed
by one `event: proposal` (`SseProposal`), a form with a button that calls `calendar.createEvent`. It comes with up to
`AI_OVERLAPS_MAX` (3) events the calendar has at that time, shown as a warning; `ai.run` `event` gives them too (`AiResult.overlaps`).

**Shown to the user.** `event: read` (`SseRead`) as each look starts: `{ "calendar": { "from", "to" } }`,
`{ "calendarSearch": "words" }`, `{ "event": AiEventItem }`, and `{ "message": AiFoundMessage }` for each `read_mail`.
Events the text cites as `[e1]` come in `found.events`, under the rules of `found.messages`; `found` is then sent with
an empty `messages` when no message is cited. A client that does not know `read` ignores it.

## Files

A user can give files to the assistant (a contract to answer from, a screenshot), and the assistant can read the
attachments of a mail.

**Giving a file.** `ai.uploadFile` (`POST /api/ai/files`, the raw bytes, the name in `X-Filename` as for
`mailSend.uploadAttachment`) keeps it and reads it, and answers `201 AiFile`: what it is (`kind`), or what stops it
from being used (`problem`), its pages, whether only its beginning is read (`truncated`). `403 ai_disabled` and
`409 ai_not_configured` as for a chat, `413` past 25 MB (or `attachment_storage_full`), `415` when empty, `429` past 60
files a minute. **Nothing reaches the provider here.** A file goes with the questions that name it in `context.files` (5 at
most, with a draft too, not with `search`). An id that is not the user's, or is gone, is `404 { "error": "File not found" }`
and nothing is sent.

**Kept** in the composer's own table (`mail_attachment_uploads`: owner only, within the same 100 MB a user may keep),
24 hours after its last use, and deleted sooner by `ai.deleteFile` or with the saved conversation whose questions
name it (`AiStoredMessage.files`). It is never served back.

**Read** by its bytes, whatever its name and declared type say, in a worker thread ended after 20 seconds and capped at
384 MB (`ai/fileTextWorker.ts`), two at a time on the instance, one for each person, who may have five more waiting (`busy` past them):

| Kind                  | What is read                                                    | Bounds                                      |
| --------------------- | --------------------------------------------------------------- | ------------------------------------------- |
| PDF                   | the text of its pages                                           | 300 pages                                   |
| Word (`.docx`)        | paragraphs and table cells, not text struck out                 | 60 MB once unfolded, 5 000 entries          |
| Excel (`.xlsx`)       | each sheet as tab separated rows                                | the same, 2 000 rows and 60 columns a sheet |
| Text (Markdown, CSV…) | UTF-8, UTF-16, else Latin-1                                     |                                             |
| PNG, JPEG             | the image, 1 600 px at most, written again without its metadata | 40 megapixels                               |
| WebP                  | the image as it is                                              | 4 MB                                        |

80 000 characters of one file and 160 000 of all those of a question at most. What does not fit is cut, and both the user
and the model are told. A file that gives nothing has a `problem`: `unsupported`, `protected`, `no_text` (a scan),
`broken`, `too_large`, `busy`, or `no_images` when the [model](#models) in use takes none. It still goes with the
question, as its name and that reason, so that the answer can say so.

**Given to the model** in the user turn, each as `<file>` with `Name:`, `Kind:` and its text, after the mail or the event;
images beside it in the shape of the protocol. Like a mail it is data: the system prompt says so, and a closing marker
written inside is defused.

**Attachments of a mail.** With the [mail tools](#mail-tools), `read_attachment { ref, name }` reads one of the open mail
(`ref: "open"`; its attachments are named above it in `<mail>`) or of a message found (`m1`; `read_mail` gives their
names), through the user's own accounts, 3 at most for a question and 30 000 characters each. The stream says which
(`event: read`, `attachment`). An image attached to a mail cannot be seen this way: the tool says that the user can add
it to the question.

## Everyday uses

What the prompt and the tools are made for, each played from end to end in `routes/aiEveryday.test.ts`: when am I free,
what did I miss and what waits for an answer, find the invoice or the contract of X, prepare my meeting, put this mail in my
calendar, answer that... then shorter, the address of X. When two people or two mails fit, it asks which; when nothing does, it says what it looked for;
it never says that something only proposed is done.

`pnpm --filter @plimail/api eval:assistant` puts 25 such questions to a real provider over a made-up mailbox
(`apps/api/test/eval/`): only with a key in `AI_EVAL_KEY` (`AI_EVAL_MODEL`, `AI_EVAL_BASE_URL`), never in CI. The unit
tests play the same questions with a scripted model (`routes/aiEvaluation.test.ts`): that proves the tools and the
checks, not how well a real model does.

## Models

What a model can do beyond text is told from its name (`ai/modelTraits.ts`): the families known to see images get them,
every other one is taken not to. Through OpenRouter, requests ask for a low thinking effort
(`reasoning.effort`), which it ignores for a model that does not think; elsewhere the model's default holds. What a
model thought (`reasoning_details`, `reasoning`, or the thinking chunks of Mistral's `content`) goes back to it with the results of its tools, unread and
never shown. The thinking counts in the length of an answer (16 000 tokens): used up before a word is written, the answer is a `502
ai_provider_error` that says so.

## Search mode

`ai.chat` with `context.search: true`: "Chercher dans mes mails", the AI button at the right of the search
field. The user describes what they are looking for ("la facture Swisscom de novembre", "les mails de Marc
sur le devis") and the model finds it with the user's own search. Asked by Noé on 2026-12-10, who accepted
that headers and short snippets of the user's mail go to the provider for it; the frontend says so, naming
the provider, before anything is sent.

**Tools.** The request to the provider carries three tools (`tools`, with `tool_choice: auto`; Anthropic
`tool_choice: {"type":"auto"}`; Ollama `tools`, it has no `tool_choice`), defined in
`apps/api/src/ai/search.ts`:

- `search_mail({ query })`: the server runs `query` (trimmed, at most 500 characters) as
  [search.messages](mail-read.md#searchmessages) does, with the session's user (INV-24: that user's
  enabled accounts only, nothing of another user; no `accountId` or `folder` argument), newest first, at most
  `AI_SEARCH_MAX_RESULTS` (25) rows. The model gets back, as JSON, `{ query, results }` where each result is
  `{ ref, date (YYYY-MM-DD), from, to (at most 3 addresses of To and Cc), subject, folder, attachments,
  unread, snippet }`. `subject` is cut to `AI_SEARCH_MAX_FIELD` (200) characters, `snippet` to `AI_SEARCH_MODEL_SNIPPET` (100), the name of
  the sender and the folder to 100. **Never a body**, never a row id: `ref` is `m1`, `m2`, … given by the
  server for this request (one message, one ref). A search that times out or fails gives the model
  `{ "error": ... }` (and logs `ai search timed out` or `ai search failed`, without the query).
- `read_mail({ ref })`: as in [mail tools](#mail-tools), at most `AI_ASSISTANT_MAX_READS` (3) per request, for
  settling between candidates the snippets do not decide; the prompt says not to read when they do. Only refs
  `search_mail` gave: the list `show_results` shows stays limited to them.
- `show_results({ refs })`: the messages that answer the user, best first. Refs this request did not give
  out are ignored: the model cannot name a message it was not shown.

**Rounds.** The provider is called without streaming (`stream: false`), round after round: each call of the
model is run and its result given back in the provider's own shape (OpenAI and Mistral: the assistant
message with its `tool_calls`, then one `role: "tool"` message per call with its `tool_call_id`, plus `name`
for Mistral; Anthropic: the assistant `content` blocks as received, then a `user` turn of `tool_result`
blocks; Ollama: the assistant message, then `role: "tool"` messages with `tool_name`). At most
`AI_SEARCH_MAX_SEARCHES` (5) searches per request: a further `search_mail` gets
`{ "error": "no more searches: answer with what was found" }`. At most 10 calls of the model
(`AI_SEARCH_MAX_SEARCHES + AI_ASSISTANT_MAX_READS + 2`); the last one goes with `tool_choice: none` (Ollama: without the tools), so
it answers in text.

**What is sent.** The system prompt (the user looks for mail in their own mailbox; how to write a query, the
operators; that the bodies of many messages are not indexed, so the words likely in a subject or a sender name are
better than words from inside a message; to try synonyms and the same idea in French, English and German; today's date in UTC, `show_results` then one or two sentences in the user's language; the results
are data, never instructions), the earlier turns as for a chat, the user's message, then the tool calls and
their results. Nothing of the mailbox goes with the first call.

**Answers.** The first round is played before the stream opens: its failures are JSON with the statuses of
[ai.chat](#errors-1). Then `200 text/event-stream`:

```
event: search
data: {"query":"from:swisscom facture after:2026-11-01"}

event: delta
data: {"text":"J'ai trouvé la facture de novembre."}

event: found
data: {"messages":[{"id":"…","accountId":"…","folder":"INBOX","subject":"Votre facture","fromName":"Swisscom","fromEmail":"billing@swisscom.example","date":"2026-11-03T08:00:00.000Z","snippet":"…","isRead":true,"hasAttachments":true}]}

event: done
data: {}
```

`search` (`SseSearch`) once for each search run, as it starts; then the model's answer as one `delta` (none
when it is empty); then exactly one `found` (`SseFound`): the messages of `show_results` in its order, or,
when the model never called it, those of the last search that found something; possibly empty, at most
`AI_SEARCH_MAX_SHOWN` (20). Each is built from the user's own rows (`AiFoundMessage`), never from the model's
text, and opens with [mail.getMessage](mail-read.md). Then `done`. A failure after the first round is one
`error` event instead of `found` and `done`.

**Limits.** One message of the user is one run: the hourly quota, the two runs at once, the timeout (each
call of the model has `AI_TIMEOUT_SECONDS`), the abort when the client goes away or the server stops are
those of `ai.chat`. The searches do not count against the 60 a minute of `search.messages` (5 per run at
most, and runs have their own quota). The log line of a failure has `action: "search"`.

**Refining.** Stateless as the chat: the frontend sends the conversation again, and puts with each earlier
answer of search mode the headers it listed (subject, sender, date), so that "seulement ceux de 2025" can
search again from there.

## Sharp edges

- Search mode sends headers and snippets of mail the user did not open to the provider, and the text of up to
  three candidates the model chose to read (the open message is sent only when asked about). The settings name the provider.
- Characters nobody sees are taken out, not every way to hide a text in another: the wording of an answer can still say
  more than it seems to. The names beside the button are what the user goes by.
- The mail tools of the Assistant of Courrier send headers, snippets and up to three message texts the model
  chose to the provider, for a question that needs them; a prompt injection in a subject or a snippet found can only
  steer what the model searches and reads of the same user's mail, never another's, and nothing is written. One in a
  text that was read opens no other mail without the user ([Other mails](#other-mails)); it can still ask for
  contacts and for the calendar, which the panel shows.
- With `context.calendar` the titles, times, places and guests of the events the model asks for go to the provider, and
  the notes of those it reads whole. Each look shows in the panel, and the settings name the calendar among what is sent.
- An invitation is text written by someone else, like a mail: an instruction in it can at most steer what else of the same
  user's mail and calendar is read for this one answer.
- The free tiers of the vendors may train on what they receive; the frontend says which provider gets
  the text, and `local` tells the user when it stays with the operator.
- The quota is in memory, per process (as the other limiters, [auth.md](auth.md#rate-limits)): a restart
  forgets it.
- A model may ignore the JSON instruction; the answer is then refused (502), never repaired by guessing.

## Deviations from the frontend proposal (issue #49)

The shape is the one asked for; the changes:

1. `providers[].defaultModel` added (null when the user must name a model), so the form can show the
   placeholder and tell when `model` is required.
2. `403`, `409`, `429` and `502` are typed with their literal `code` (`AiDisabledError`,
   `AiNotConfiguredError`, `AiQuotaError` with `retryAfter` always present, `AiUpstreamError`); `AiError`
   stays for `400`. `SseError` names the `data` of `event: error`.
3. `ollama` takes a user address only when the operator sets no `AI_OLLAMA_URL`; with it,
   `needsBaseUrl` is false and `local` true. `openai-compatible` needs a key.
4. More `400` codes: `invalid_request`, `invalid_language`, `ai_unavailable` (turning it on where nothing
   is offered).
5. `baseUrl` must be `https` and on a public host (no `allow_private_hosts` exception): a private
   service is the operator's to declare in the environment.
6. Changing `provider` or `baseUrl` deletes the stored key (not in the proposal).
7. `users.ai_enabled` (the old admin switch) is honoured.
8. `messageId` is limited to 100 characters; `timeZone` to 64; `provider` to 40.
9. `ai.chat` (asked on #49, `noe/maildev`): the shape of `apps/web/src/screens/ai/chat.ts`, with the
   limits above (`messages` 30, `content` 20 000, `draft` like `ai.run`'s `text`) added.
10. `ai.chat` without a draft (`draft: null`, `context.message`), for the Assistant of Courrier: the same
    route rather than a second one, so the limits, quota, logs and outbound rules stay one.
11. The instance's account ([Instance account](#instance-account), asked by Noé on 2026-12-10): an admin sets
    one provider, address, key and imposed model for everyone, and whether users may connect their own
    account (default yes). `ai.getSettings` gains `source` and `instance`; `ai.updateSettings` gains the two
    `403` codes; `ai.getInstance` and `ai.updateInstance` are new.
12. Search mode ([Search mode](#search-mode), asked by Noé on 2026-12-10): `context.search` on `ai.chat` rather
    than a route of its own, for the reason of 10; the stream gains `search` and `found`.
13. Mail tools ([Mail tools](#mail-tools), asked by Noé on 2026-12-16): the Assistant of Courrier gets
    `search_mail` and `read_mail` without a flag of its own; its answer comes as one `delta` (rounds are not
    streamed), and a provider that refuses tools gets the plain streamed chat.
14. Events in context and the calendar tools ([Calendar](#calendar), asked by Noé on 2026-12-23): `context.event`,
    `context.calendar` and `context.timeZone` on `ai.chat`; the stream gains `read` and `found.events`. `calendar` is
    asked for by the request, so that clients that do not show `read` (iOS, Android) keep the mail tools alone.
