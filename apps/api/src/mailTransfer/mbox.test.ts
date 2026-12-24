import { describe, expect, it } from 'vitest';
import { asctime, exportFileName, mboxEntry } from './mbox.ts';
import { prepareMessage } from './message.ts';

const none = { seen: false, answered: false, flagged: false };
const at = new Date(Date.UTC(2026, 11, 1, 10, 0, 0));

describe('mbox entries of a folder export', () => {
  it('writes the separator date as asctime in UTC', () => {
    expect(asctime(at)).toBe('Tue Dec  1 10:00:00 2026');
    expect(asctime(new Date(Date.UTC(2026, 11, 10, 23, 5, 9)))).toBe('Thu Dec 10 23:05:09 2026');
  });

  it('quotes every From line of the message one more time (mboxrd), headers and body alike', () => {
    const raw = Buffer.from('Subject: x\r\n\r\nFrom me\r\n>From you\r\n>>From them\r\nnot From here\r\n');
    expect(mboxEntry(raw, at, none).toString('latin1')).toBe(
      'From MAILER-DAEMON Tue Dec  1 10:00:00 2026\nStatus: O\nSubject: x\n\n>From me\n>>From you\n>>>From them\nnot From here\n\n',
    );
  });

  it('keeps every byte that is not a line end, and ends an entry without a final newline with a blank line', () => {
    const raw = Buffer.concat([Buffer.from('Subject: =?x?=\r\n\r\ncaf'), Buffer.from([0xe9, 0x0d, 0x41])]);
    const out = mboxEntry(raw, at, { seen: true, answered: false, flagged: false });
    expect(out.toString('latin1').endsWith('café\rA\n\n')).toBe(true);
  });

  it('does not add a Status header to a message that has one', () => {
    const raw = Buffer.from('Status: RO\r\nSubject: x\r\n\r\nbody\r\n');
    const text = mboxEntry(raw, at, { seen: false, answered: true, flagged: true }).toString('latin1');
    expect(text.match(/^(X-)?Status:/gm)).toEqual(['Status:']);
  });

  it('round-trips through the import: same flags, same date, same bytes once From lines are unquoted', () => {
    const raw = Buffer.from(
      'Date: Tue, 01 Dec 2026 10:00:00 +0000\r\nMessage-ID: <rt@x>\r\nSubject: x\r\n\r\nFrom the start\r\n',
    );
    const entry = mboxEntry(raw, at, { seen: true, answered: true, flagged: true }).toString('latin1');
    // what the web's reader sends back: the separator line dropped, one `>` taken off quoted From lines
    const back = entry
      .split('\n')
      .slice(1)
      .join('\n')
      .replace(/\n\n$/, '\n')
      .replace(/^>(>*From )/gm, '$1');
    const p = prepareMessage(Buffer.from(back, 'latin1').toString('base64'));
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.flags.sort()).toEqual(['\\Answered', '\\Flagged', '\\Seen']);
    expect(p.messageId).toBe('<rt@x>');
    expect(p.raw.toString('latin1').replace(/^X-Plimail-Imported: .*\r\n/, '')).toBe(
      `Status: RO\r\nX-Status: AF\r\n${raw.toString('latin1')}`,
    );
  });

  it('names the file after the folder and the day, without path separators', () => {
    expect(exportFileName('INBOX', at)).toBe('INBOX-2026-12-01.mbox');
    expect(exportFileName('Clients/2026.Q4', at)).toBe('Clients-2026-Q4-2026-12-01.mbox');
    expect(exportFileName('../..', at)).toBe('mails-2026-12-01.mbox');
  });
});
