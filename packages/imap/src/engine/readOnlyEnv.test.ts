import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMAP_READ_ONLY_BOOT_LINE, imapReadOnly } from './index.ts';

describe('imapReadOnly', () => {
  it('is on for any value but empty, 0 or false', () => {
    for (const v of ['1', 'true', 'TRUE', 'True', 'yes', 'on', ' 1 ', '2', 'enabled'])
      expect(imapReadOnly({ IMAP_READ_ONLY: v }), v).toBe(true);
  });

  it('is off when unset, empty, 0 or false', () => {
    expect(imapReadOnly({})).toBe(false);
    for (const v of ['', '  ', '0', ' 0 ', 'false', 'FALSE', 'False'])
      expect(imapReadOnly({ IMAP_READ_ONLY: v }), JSON.stringify(v)).toBe(false);
  });
});

it('deploy/shadow/lib.sh checks the exact boot line the engine logs', () => {
  const lib = readFileSync(new URL('../../../../deploy/shadow/lib.sh', import.meta.url), 'utf8');
  expect(lib).toContain(`GUARD_LOG_IMAP='${IMAP_READ_ONLY_BOOT_LINE}'`);
});
