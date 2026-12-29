import { ApiError } from '@plimail/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateGoneError } from '../../app/createOnce.ts';
import { t } from '../../strings.ts';
import * as toasts from '../../toast/store.ts';
import { isConflict, sayLate, writeError } from './errors.ts';

const err = (status: number, body: Record<string, unknown>) =>
  new ApiError('calendar.updateEvent', status, body);

describe('write errors', () => {
  it('tells a conflict from any other failure, for 409 and 412', () => {
    expect(isConflict(err(409, { error: 'x', code: 'conflict' }))).toBe(true);
    expect(isConflict(err(412, { error: 'x' }))).toBe(true);
    expect(isConflict(err(500, { error: 'x' }))).toBe(false);
    expect(writeError(err(409, { error: 'x', code: 'conflict' }))).toBe(t.agenda.errors.conflict);
    expect(writeError(err(412, { error: 'x' }))).toBe(t.agenda.errors.conflict);
  });

  it('says what the server said in words', () => {
    expect(writeError(err(403, { error: 'x', code: 'read_only' }))).toBe(t.agenda.errors.readOnly);
    expect(writeError(err(503, { error: 'x', code: 'caldav_read_only' }))).toBe(t.agenda.errors.writesOff);
    expect(writeError(err(403, { error: 'x', code: 'not_organizer' }))).toBe(t.agenda.errors.notOrganizer);
    expect(writeError(err(400, { error: 'x', code: 'bad_attendee' }))).toBe(t.agenda.errors.badAttendee);
    expect(writeError(err(502, { error: 'self-signed certificate' }))).toContain('auto-signé');
    // An English sentence it does not know is never shown.
    expect(writeError(err(502, { error: 'Odd refusal' }))).toBe(t.agenda.errors.generic);
    expect(writeError(new TypeError('offline'))).toBe(t.agenda.errors.network);
  });
});

describe('a save that ends once its form is closed', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['was refused', err(400, { error: 'x' }), t.agenda.errors.lateFailed],
    // Something did change since the form was opened.
    ['was made, then deleted by somebody', new CreateGoneError('x'), t.agenda.errors.lateUnsure],
  ])('says what became of an event that %s', (_n, failure, text) => {
    const shown = vi.spyOn(toasts, 'showToast').mockReturnValue(1);
    sayLate('save', 'Café', failure, false);
    expect(JSON.stringify(shown.mock.calls)).toContain(JSON.stringify(text('Café')).slice(1, -1));
  });
});
