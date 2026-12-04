import { describe, expect, it } from 'vitest';
import { hiddenKeys } from './hiddenFolders.ts';

describe('hiddenKeys', () => {
  it('reads the accountId:path list', () => {
    expect(hiddenKeys(['a:INBOX/x', 3, 'b:Spam'])).toEqual(['a:INBOX/x', 'b:Spam']);
  });

  it('reads the MailFlow shape { accountId: paths[] } instead of crashing the column', () => {
    expect(hiddenKeys({ a: ['Templates', 7], b: 'oops' })).toEqual(['a:Templates']);
  });

  it('treats anything else as nothing hidden', () => {
    expect(hiddenKeys(undefined)).toEqual([]);
    expect(hiddenKeys('a:x')).toEqual([]);
    expect(hiddenKeys(null)).toEqual([]);
  });
});
