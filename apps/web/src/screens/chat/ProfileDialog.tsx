// « Modifier le profil »: the custom status (an emoji from a small grid, a text of 100 characters at most, when it
// ends), the job title (60 at most) and the name shown. Saved with chat.updateProfile and auth.updateProfile; the
// 400 codes of the contract each have their own message. The photo keeps its own item in the menu.
import { ApiError } from '@plimail/client';
import { CHAT_JOB_TITLE_MAX, CHAT_STATUS_TEXT_MAX } from '@plimail/contract';
import { Button } from '@plimail/ui';
import { type FormEvent, useState } from 'react';
import { Heading } from 'react-aria-components';
import { formatDate } from '../../i18n/core.ts';
import { type ChatMember, useSaveProfile } from './api.ts';
import s from './Chat.module.css';
import { ChatModal } from './Dialogs.tsx';
import {
  activeStatus,
  dayValue,
  EXPIRIES,
  type Expiry,
  expiryFor,
  graphemes,
  STATUS_EMOJI,
} from './profile.ts';
import { tc } from './strings.ts';

const NAME_MAX = 100;

export function ProfileDialog({
  member,
  displayName,
  onClose,
}: {
  member: ChatMember | undefined;
  /** The account's display name (null: none). */
  displayName: string | null;
  onClose: () => void;
}) {
  const save = useSaveProfile();
  const status = activeStatus(member);
  const [name, setName] = useState(displayName ?? '');
  const [job, setJob] = useState(member?.jobTitle ?? '');
  const [emoji, setEmoji] = useState(status?.emoji ?? '');
  const [text, setText] = useState(status?.text ?? '');
  const [expiry, setExpiry] = useState<Expiry>(status?.expiresAt ? 'keep' : 'never');
  const [date, setDate] = useState(dayValue(new Date()));
  const [error, setError] = useState<string | null>(null);
  const today = new Date();
  const farthest = new Date(today.getTime() + 365 * 86_400_000);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const nextName = name.trim();
    const nextJob = job.trim();
    const nextText = text.trim();
    if (graphemes(nextName) > NAME_MAX) return setError(tc.custom.displayNameTooLong);
    const body: Parameters<typeof save.mutateAsync>[0] = {};
    const chat: NonNullable<typeof body.chat> = {};
    if (nextJob !== (member?.jobTitle ?? '')) chat.jobTitle = nextJob === '' ? null : nextJob;
    const hasStatus = nextText !== '' || emoji !== '';
    const expiresAt = hasStatus ? expiryFor(expiry, new Date(), date, status?.expiresAt ?? null) : null;
    const statusChanged = hasStatus
      ? nextText !== (status?.text ?? '') ||
        emoji !== (status?.emoji ?? '') ||
        expiresAt !== (status?.expiresAt ?? null)
      : status !== null;
    if (statusChanged)
      chat.customStatus = hasStatus ? { text: nextText, emoji: emoji || null, expiresAt } : null;
    if (Object.keys(chat).length > 0) body.chat = chat;
    if (nextName !== (displayName ?? '')) body.displayName = nextName === '' ? null : nextName;
    if (!body.chat && body.displayName === undefined) return onClose();
    try {
      await save.mutateAsync(body);
      onClose();
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      setError(
        code && code in tc.custom.errors
          ? tc.custom.errors[code as keyof typeof tc.custom.errors]
          : tc.custom.errors.other,
      );
    }
  }

  const textCount = graphemes(text.trim());
  const jobCount = graphemes(job.trim());
  return (
    <ChatModal onClose={onClose} wide>
      <form onSubmit={submit} className={s.form} noValidate>
        <Heading slot="title" className={s.dialogTitle}>
          {tc.custom.title}
        </Heading>
        <p className={s.dialogText}>{tc.custom.intro}</p>
        <label className={s.field}>
          {tc.custom.displayName}
          <input
            className={s.input}
            value={name}
            autoComplete="name"
            // biome-ignore lint/a11y/noAutofocus: the first field of the dialog
            autoFocus
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </label>
        <label className={s.field}>
          <span className={s.fieldHead}>
            {tc.custom.jobTitle}
            <span className={jobCount > CHAT_JOB_TITLE_MAX ? s.countOver : s.count}>
              {tc.custom.count(jobCount, CHAT_JOB_TITLE_MAX)}
            </span>
          </span>
          <input
            className={s.input}
            value={job}
            aria-label={tc.custom.jobTitle}
            placeholder={tc.custom.jobTitlePlaceholder}
            aria-invalid={jobCount > CHAT_JOB_TITLE_MAX ? true : undefined}
            onChange={(e) => {
              setJob(e.target.value);
              setError(null);
            }}
          />
        </label>
        <fieldset className={s.statusSet}>
          <legend className={s.statusLegend}>{tc.custom.statusLegend}</legend>
          <div className={s.statusRow}>
            <span className={s.statusChosen} aria-hidden="true">
              {emoji || '🙂'}
            </span>
            <input
              className={s.input}
              aria-label={tc.custom.statusText}
              value={text}
              placeholder={tc.custom.statusPlaceholder}
              aria-invalid={textCount > CHAT_STATUS_TEXT_MAX ? true : undefined}
              onChange={(e) => {
                setText(e.target.value);
                setError(null);
              }}
            />
            <span className={textCount > CHAT_STATUS_TEXT_MAX ? s.countOver : s.count}>
              {tc.custom.count(textCount, CHAT_STATUS_TEXT_MAX)}
            </span>
          </div>
          <fieldset className={s.emojiRow} aria-label={tc.custom.emoji}>
            {STATUS_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                className={s.paletteButton}
                aria-label={tc.custom.chooseEmoji(e)}
                aria-pressed={emoji === e}
                onClick={() => {
                  setEmoji(emoji === e ? '' : e);
                  setError(null);
                }}
              >
                {e}
              </button>
            ))}
          </fieldset>
          <div className={s.statusRow}>
            <label className={s.field}>
              {tc.custom.expiry}
              <select
                className={s.input}
                value={expiry}
                onChange={(e) => {
                  setExpiry(e.target.value as Expiry);
                  setError(null);
                }}
              >
                {status?.expiresAt && (
                  <option value="keep">
                    {tc.custom.until(
                      formatDate(status.expiresAt, {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      }),
                    )}
                  </option>
                )}
                {EXPIRIES.map((x) => (
                  <option key={x} value={x}>
                    {tc.custom.expiries[x]}
                  </option>
                ))}
              </select>
            </label>
            {expiry === 'date' && (
              <label className={s.field}>
                {tc.custom.date}
                <input
                  type="date"
                  className={s.input}
                  value={date}
                  min={dayValue(today)}
                  max={dayValue(farthest)}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setError(null);
                  }}
                />
              </label>
            )}
          </div>
          {(emoji !== '' || text !== '') && (
            <div>
              <Button
                onPress={() => {
                  setEmoji('');
                  setText('');
                  setExpiry('never');
                }}
              >
                {tc.custom.clear}
              </Button>
            </div>
          )}
        </fieldset>
        {error && (
          <p className={s.error} role="alert">
            {error}
          </p>
        )}
        <div className={s.actions}>
          <Button onPress={onClose}>{tc.cancel}</Button>
          <Button variant="primary" type="submit" isDisabled={save.isPending}>
            {tc.save}
          </Button>
        </div>
      </form>
    </ChatModal>
  );
}
