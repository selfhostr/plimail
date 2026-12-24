import { ApiError } from '@plimail/client';
import { describe, expect, it } from 'vitest';
import { plainError, plainMessage } from './plain.ts';

const asked = (status: number, error: string, code?: string) =>
  new ApiError('x', status, { error, ...(code ? { code } : {}) });

describe('plainMessage', () => {
  it.each([
    ['Incorrect password', 'Mot de passe incorrect.'],
    ['Password must be at least 8 characters', 'Le mot de passe doit faire au moins 8 caractères.'],
    ['Password must be at most 72 bytes', 'Le mot de passe est trop long : 72 octets au plus.'],
    ['Username already taken', 'Ce nom d’utilisateur est déjà pris.'],
    [
      'self-signed certificate',
      'Le certificat de ce serveur n’est pas reconnu : il est auto-signé, expiré ou ne correspond pas au nom.',
    ],
    ['getaddrinfo ENOTFOUND mail.example.org', 'Ce nom de serveur n’existe pas. Vérifiez son orthographe.'],
    ['connect ECONNREFUSED 10.0.0.2:25', 'Le serveur refuse cette connexion. Vérifiez le port.'],
    ['connect ETIMEDOUT', 'Le serveur ne répond pas. Vérifiez l’adresse et le port.'],
    [
      'Error upgrading connection with STARTTLS: 502 5.5.1 not implemented',
      'Ce serveur n’offre pas la connexion chiffrée (STARTTLS).',
    ],
    [
      'Invalid login: 535 5.7.8 Authentication failed',
      'Le serveur a refusé le nom d’utilisateur ou le mot de passe.',
    ],
    ['Too many attempts. Try again later.', 'Trop de tentatives. Réessayez plus tard.'],
    ['JMAP: no session found for this server', 'Aucun serveur JMAP trouvé à cette adresse.'],
    [
      'JMAP: this address leads to another server, jmap.autre.test. Type the password again to use it',
      'Cette adresse mène à un autre serveur (jmap.autre.test). Saisissez de nouveau le mot de passe pour l’utiliser.',
    ],
  ])('says %s in the app’s words', (english, french) => {
    expect(plainMessage(english)).toBe(french);
  });

  it('knows nothing of a message it was not given', () => {
    expect(plainMessage('Something odd happened')).toBeNull();
    expect(plainMessage('')).toBeNull();
    expect(plainMessage(undefined)).toBeNull();
  });
});

describe('plainError', () => {
  it('maps the code first, then the status, then the message', () => {
    expect(plainError(asked(400, 'whatever', 'wrong_password'))).toBe('Mot de passe incorrect.');
    expect(plainError(asked(429, 'Slow down'))).toBe('Trop de tentatives. Réessayez plus tard.');
    expect(plainError(asked(400, 'Password must be at least 8 characters'))).toBe(
      'Le mot de passe doit faire au moins 8 caractères.',
    );
  });

  it('gives a general sentence for the unknown ones, or the one asked for, never the English', () => {
    const odd = asked(400, 'Something odd happened');
    expect(plainError(odd)).toBe(
      'Le serveur a refusé cette demande. Vérifiez ce que vous avez saisi, puis réessayez.',
    );
    expect(plainError(odd)).not.toContain('odd');
    expect(plainError(odd, 'Impossible d’enregistrer.')).toBe('Impossible d’enregistrer.');
    expect(plainError(new Error('boom'), 'Impossible d’enregistrer.')).toBe('Impossible d’enregistrer.');
    expect(plainError(new ApiError('x', 500, null), 'Impossible d’enregistrer.')).toBe(
      'Impossible d’enregistrer.',
    );
  });
});
