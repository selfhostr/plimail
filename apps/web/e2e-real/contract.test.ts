import { describe, expect, it } from 'vitest';
import { findRoute } from './contract.ts';

describe('findRoute', () => {
  it('prefers a literal segment over a parameter', () => {
    expect(findRoute('PUT', '/api/accounts/abc')?.id).toBe('accounts.update');
    expect(findRoute('PATCH', '/api/accounts/order')?.id).toBe('accounts.reorder');
    expect(findRoute('POST', '/api/accounts/autodiscover')?.id).toBe('accounts.autodiscover');
  });

  it('matches every segment and the method', () => {
    expect(findRoute('GET', '/api/mail/messages/m1')?.id).toBe('mail.getMessage');
    expect(findRoute('GET', '/api/mail/messages/m1/attachments/2')?.id).toBe('mail.getAttachment');
    expect(findRoute('DELETE', '/api/accounts/abc')?.id).toBe('accounts.delete');
    expect(findRoute('GET', '/api/mail/messages/m1/nope')).toBeUndefined();
    expect(findRoute('PATCH', '/api/mail/messages/m1')).toBeUndefined();
  });
});
