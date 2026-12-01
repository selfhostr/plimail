import { describe, expect, it } from 'vitest';
import { renderCalendarInvite } from './calendarInvite.ts';
import { downloadBody } from './download.ts';
import { fakeBodyClient } from './fakeBodyClient.testkit.ts';

const ICS = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'BEGIN:VEVENT',
  'SUMMARY:Planning\\, Q1',
  'DTSTART;TZID="(UTC-05:00) Eastern Time":20261201T140000',
  'DTEND;TZID="(UTC-05:00) Eastern Time":20261201T153000',
  'LOCATION:Room <b>7</b>',
  'ORGANIZER;CN=Ana:mailto:ana@lab.test',
  'DESCRIPTION:Line one\\nLine two',
  'BEGIN:VALARM',
  'DESCRIPTION:REMINDER',
  'END:VALARM',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('renderCalendarInvite', () => {
  it('renders what, when, where, organizer and the description, escaped', () => {
    const out = renderCalendarInvite(ICS);
    expect(out?.html).toContain('Meeting invitation');
    expect(out?.html).toContain('Planning, Q1');
    expect(out?.html).toContain(
      'Tuesday, December 1, 2026, 2:00 PM – 3:30 PM (UTC-05:00) Eastern Time'.replace(
        '(UTC-05:00) Eastern Time',
        '(UTC-05:00) Eastern Time',
      ),
    );
    expect(out?.html).toContain('Room &lt;b&gt;7&lt;/b&gt;');
    expect(out?.html).toContain('Ana &lt;ana@lab.test&gt;');
    expect(out?.html).not.toContain('REMINDER');
    expect(out?.text).toContain('Line one\nLine two');
  });

  it('shows an all-day event through the day before its exclusive end', () => {
    const out = renderCalendarInvite(
      'BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Off\nDTSTART;VALUE=DATE:20261201\nDTEND;VALUE=DATE:20261203\nEND:VEVENT\nEND:VCALENDAR',
    );
    expect(out?.text).toContain('Tuesday, December 1, 2026 – Wednesday, December 2, 2026');
  });

  it('returns null for text without an event', () => {
    expect(renderCalendarInvite('BEGIN:VCALENDAR\nEND:VCALENDAR')).toBeNull();
    expect(renderCalendarInvite('hello')).toBeNull();
  });
});

describe('a message whose only body is text/calendar', () => {
  const cal = (size: number) => ({
    part: '1',
    type: 'text/calendar',
    parameters: { charset: 'utf-8', method: 'REQUEST' },
    size,
  });

  it('shows the invite card instead of nothing', async () => {
    const { client } = fakeBodyClient(cal(ICS.length), { '1': Buffer.from(ICS) });
    const body = await downloadBody(client, 1);
    expect(body?.html).toContain('Planning, Q1');
    expect(body?.text).toContain('Where: Room <b>7</b>');
    expect(body?.attachments).toEqual([]);
  });

  it('falls back to the raw calendar text when there is no event to render', async () => {
    const raw = 'BEGIN:VCALENDAR\r\nMETHOD:PUBLISH\r\nEND:VCALENDAR';
    const { client } = fakeBodyClient(cal(raw.length), { '1': Buffer.from(raw) });
    const body = await downloadBody(client, 1);
    expect(body?.html).toBeNull();
    expect(body?.text).toBe(raw);
  });

  it('is not downloaded when the message has a text body', async () => {
    const { client, calls } = fakeBodyClient(
      {
        type: 'multipart/alternative',
        childNodes: [
          { part: '1', type: 'text/plain', size: 2 },
          { part: '2', type: 'text/calendar', size: ICS.length },
        ],
      },
      { '1': Buffer.from('hi'), '2': Buffer.from(ICS) },
    );
    const body = await downloadBody(client, 1);
    expect(body?.text?.trim()).toBe('hi');
    expect(calls).not.toContain('download 2');
  });
});
