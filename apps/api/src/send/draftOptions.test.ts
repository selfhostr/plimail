import { describe, expect, it } from 'vitest';
import { draftOptionsFromHeaders } from './draftOptions.ts';

describe('draftOptionsFromHeaders', () => {
  it('reads X-Priority first, then Importance, then Priority', () => {
    const p = (h: string) => draftOptionsFromHeaders(`Subject: x\r\n${h}\r\n\r\nbody`).priority;
    expect(p('X-Priority: 1 (Highest)')).toBe('high');
    expect(p('X-Priority: 2')).toBe('high');
    expect(p('X-Priority: 3 (Normal)')).toBe('normal');
    expect(p('X-Priority: 5 (Lowest)\r\nImportance: High')).toBe('low');
    expect(p('Importance: high')).toBe('high');
    expect(p('Importance: Low')).toBe('low');
    expect(p('Priority: urgent')).toBe('high');
    expect(p('Priority: non-urgent')).toBe('low');
    expect(p('X-Priority: garbage')).toBe('normal');
    expect(p('')).toBe('normal');
  });

  it('asks for a read receipt only with a non-empty Disposition-Notification-To, in the header block', () => {
    const r = (h: string) => draftOptionsFromHeaders(new TextEncoder().encode(h)).readReceipt;
    expect(r('Subject: x\r\nDisposition-Notification-To:\r\n <ana@example.org>\r\n\r\n')).toBe(true);
    expect(r('Subject: x\r\nDisposition-Notification-To: \r\n\r\n')).toBe(false);
    expect(r('Subject: x\r\n\r\nDisposition-Notification-To: <in@body>')).toBe(false);
  });
});
