import { describe, expect, it } from 'vitest';
import { appPasswordProvider, describeFailure } from './errors.ts';

const email = 'noe@exemple.ch';

describe('describeFailure', () => {
  it('tells a refused password from the server code', () => {
    const v = describeFailure({ code: 'auth_failed', raw: 'AUTHENTICATIONFAILED', email });
    expect(v).toMatchObject({ kind: 'password', title: 'Mot de passe refusé', action: 'password' });
  });

  it('asks for an app password on Gmail and iCloud, with the provider named', () => {
    const g = describeFailure({ code: 'auth_failed', raw: 'Invalid credentials', email: 'a@gmail.com' });
    expect(g.kind).toBe('app_password');
    expect(g.hint).toContain('Gmail');
    expect(describeFailure({ code: 'auth_failed', raw: 'x', email: 'a@icloud.com' }).hint).toContain(
      'iCloud',
    );
    expect(appPasswordProvider('a@exemple.ch')).toBeNull();
  });

  it('reads an unknown host, an invalid certificate and a silent server from the raw text', () => {
    expect(
      describeFailure({ code: 'connection', raw: 'getaddrinfo ENOTFOUND mail.exemple.ch', email }),
    ).toMatchObject({
      kind: 'not_found',
      action: 'server',
    });
    expect(describeFailure({ code: 'connection', raw: 'self-signed certificate', email })).toMatchObject({
      kind: 'certificate',
      action: 'trust',
    });
    expect(describeFailure({ code: 'connection', raw: 'connect ETIMEDOUT 1.2.3.4:993', email }).kind).toBe(
      'unreachable',
    );
  });

  it('says a server without encryption as such, not as a bad certificate, and who can accept it', () => {
    const raw =
      'IMAP: mail.exemple.ch offers no encryption (STARTTLS), so the password was not sent. Use its TLS port (993), or, if the server is yours, ask the administrator to accept mail servers without encryption, then turn on "Don\'t verify the server certificate" for this account.';
    const v = describeFailure({ code: 'connection', raw, email });
    expect(v).toMatchObject({ kind: 'no_encryption', action: 'server' });
    expect(v.hint).toContain('Administration, Mails automatiques');
    const smtp = 'SMTP: Error upgrading connection with STARTTLS: 502';
    expect(describeFailure({ code: 'connection', raw: smtp, email }).kind).toBe('no_encryption');
  });

  it('maps the OAuth and Microsoft codes to their own action', () => {
    expect(describeFailure({ code: 'oauth_reauth', raw: '', email }).action).toBe('reauth');
    expect(describeFailure({ code: 'ms_imap_disabled_work', raw: '', email }).kind).toBe('ms_imap');
  });

  it('shows the raw text of what it cannot classify, so nothing is silent', () => {
    expect(describeFailure({ code: 'connection', raw: 'weird failure 42', email }).hint).toContain(
      'weird failure 42',
    );
  });

  it('tells a port and encryption mismatch, and a closed port, apart from a silent server', () => {
    expect(
      describeFailure({ code: 'connection', raw: 'error:0A00010B:SSL routines::wrong version number', email })
        .kind,
    ).toBe('tls_mismatch');
    expect(
      describeFailure({ code: 'connection', raw: 'connect ECONNREFUSED 127.0.0.1:993', email }),
    ).toMatchObject({
      kind: 'port_closed',
      action: 'server',
    });
  });
});
