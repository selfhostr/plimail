import { ApiError } from '@plimail/client';
import { CreateGoneError, leavesDoubt, NoAnswerError } from '../../app/createOnce.ts';
import { plainMessage } from '../../app/plain/plain.ts';
import { t } from '../../strings.ts';
import { showToast } from '../../toast/store.ts';
import { tc } from './moreStrings.ts';

/** A write the server refused because the event changed under it (the etag no longer matches). */
export function isConflict(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 409 || err.status === 412);
}

/**
 * The same for an answer to an invitation, or its adding to the agenda. `busy`: an earlier one is still being sent, and may
 * be written already; nothing was changed elsewhere.
 */
export function answerError(err: unknown): string {
  return err instanceof ApiError && err.status === 409 && err.code === 'busy'
    ? tc.answerBusy
    : writeError(err);
}

/**
 * A save or a delete that failed once its form was closed, said outside of it until dismissed, on any page. `mayBeThere`:
 * a part of it is done, or may be, whatever this last failure says.
 */
export function sayLate(what: 'save' | 'delete', title: string, err: unknown, mayBeThere = false) {
  const e = t.agenda.errors;
  const unsure = mayBeThere || leavesDoubt(err) || err instanceof NoAnswerError;
  const text =
    what === 'save' ? (unsure ? e.lateUnsure : e.lateFailed) : unsure ? e.deleteUnsure : e.deleteFailed;
  showToast({ text: text(title.trim() || t.agenda.untitled), tone: 'error', close: { label: e.dismiss } });
}

/** What to tell the user about a failed write, in words: a conflict is never shown as a generic failure. */
export function writeError(err: unknown): string {
  if (err instanceof NoAnswerError) {
    // What the calendar server said, when it did say something: the reason serves more than the doubt.
    const { cause } = err;
    return cause instanceof ApiError && cause.status === 502 && plainMessage(cause.message)
      ? writeError(cause)
      : t.agenda.errors.noAnswer;
  }
  if (err instanceof CreateGoneError) return t.agenda.errors.gone;
  if (!(err instanceof ApiError)) return t.agenda.errors.network;
  if (isConflict(err)) return t.agenda.errors.conflict;
  switch (err.code) {
    case 'read_only':
      return t.agenda.errors.readOnly;
    case 'caldav_read_only':
      return t.agenda.errors.writesOff;
    case 'not_organizer':
    case 'not_organizer_time':
      return t.agenda.errors.notOrganizer;
    case 'bad_attendee':
      return t.agenda.errors.badAttendee;
    case 'no_sender':
      return t.agenda.errors.noSender;
    case 'color_unavailable':
      return t.agenda.errors.colorUnavailable;
    case 'smtp_disabled':
      return t.agenda.errors.smtpOff;
    default:
  }
  const known = plainMessage(err.message);
  if (err.status === 502 && known) return t.agenda.errors.refused(known);
  if (err.status === 400 && known) return t.agenda.errors.invalid(known);
  return t.agenda.errors.generic;
}
