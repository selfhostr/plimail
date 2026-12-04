import { describe, expect, it } from 'vitest';
import { parseChallenges } from './challenges.ts';

const schemes = (h: string) => parseChallenges(h).map((c) => c.scheme);

describe('parseChallenges', () => {
  it('reads the schemes of the RFC 9110 example', () => {
    const h = 'Newauth realm="apps", type=1, title="Login to \\"apps\\"", Basic realm="simple"';
    expect(schemes(h)).toEqual(['newauth', 'basic']);
    expect(parseChallenges(h)[1]?.raw).toBe('Basic realm="simple"');
  });

  it('never takes a scheme name inside a quoted parameter', () => {
    expect(schemes('Bearer realm="Basic"')).toEqual(['bearer']);
    expect(schemes('Bearer error="x, Basic realm=y"')).toEqual(['bearer']);
    expect(schemes('Bearer realm="a\\", Basic b=\\"c"')).toEqual(['bearer']);
    expect(schemes('Digest realm="x, Basic", nonce="n"')).toEqual(['digest']);
  });

  it('splits Digest and Basic offered together, keeping each challenge text', () => {
    const list = parseChallenges(
      'Digest realm="dav", nonce="abc", qop="auth", algorithm=MD5, Basic realm="dav"',
    );
    expect(list).toEqual([
      { scheme: 'digest', raw: 'Digest realm="dav", nonce="abc", qop="auth", algorithm=MD5' },
      { scheme: 'basic', raw: 'Basic realm="dav"' },
    ]);
  });

  it('copes with a token68, a bare scheme and noise', () => {
    expect(schemes('Negotiate abc==, Basic')).toEqual(['negotiate', 'basic']);
    expect(schemes('Basic')).toEqual(['basic']);
    expect(schemes('')).toEqual([]);
    expect(schemes(', "x", Basic realm=y')).toEqual(['basic']);
  });
});
