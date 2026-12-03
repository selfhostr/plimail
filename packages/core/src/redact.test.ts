import { describe, expect, it } from 'vitest';
import { redactHref, scrubEmails, scrubLogText } from './redact.ts';

describe('log redaction', () => {
  it('masks addresses', () => {
    expect(scrubEmails('NO [AUTHENTICATIONFAILED] Invalid credentials for ann@example.org (Failure)')).toBe(
      'NO [AUTHENTICATIONFAILED] Invalid credentials for [email] (Failure)',
    );
  });

  it('keeps the host of a CalDAV href and a stable hash, never the path', () => {
    const href = 'https://dav.example.org/calendars/ann@example.org/work/e1.ics';
    const out = redactHref(href);
    expect(out).toMatch(/^https:\/\/dav\.example\.org\/~[0-9a-f]{12}$/);
    expect(out).not.toContain('ann');
    expect(redactHref(href)).toBe(out);
    expect(redactHref('https://dav.example.org/calendars/bob@example.org/work/e1.ics')).not.toBe(out);
    expect(redactHref('/calendars/ann@example.org/work/e1.ics')).toMatch(/^~[0-9a-f]{12}$/);
  });

  it('cleans a free text: URLs reduced, then bare addresses and paths with addresses masked', () => {
    const out = scrubLogText(
      'PROPFIND https://dav.example.org/calendars/ann@example.org/ failed; /calendars/bob@example.org/x.ics 404',
    );
    expect(out).not.toMatch(/ann|bob/);
    expect(out).toContain('https://dav.example.org/~');
  });
});
