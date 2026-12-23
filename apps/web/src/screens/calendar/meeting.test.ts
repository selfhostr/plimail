import { describe, expect, it } from 'vitest';
import { meetingLink } from './meeting.ts';

const of = (location: string | null, description: string | null = null) =>
  meetingLink({ location, description });

describe('the link of a call', () => {
  it('is read from the place, else from the notes, without the punctuation after it', () => {
    expect(of('https://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij');
    expect(of('Bureau', 'Lien : https://example.zoom.us/j/123?pwd=x.')).toBe(
      'https://example.zoom.us/j/123?pwd=x',
    );
    expect(of(null, '(https://teams.microsoft.com/l/meetup-join/1)')).toBe(
      'https://teams.microsoft.com/l/meetup-join/1',
    );
  });
  it('is none for another site, one that only looks like a service, or another scheme', () => {
    expect(of('https://example.com/plan')).toBeNull();
    expect(of('https://notzoom.us/j/1')).toBeNull();
    expect(of('https://zoom.us.example.com/j/1')).toBeNull();
    expect(of('https://zoom.us@example.com/j/1')).toBeNull();
    expect(of('http://zoom.us/j/1')).toBeNull();
    expect(of('javascript:alert(1)')).toBeNull();
    expect(of(null)).toBeNull();
  });
});
