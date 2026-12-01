import { describe, expect, it } from 'vitest';
import { parseHeadersOnly } from './index.ts';

const b64 = (s: string) => Buffer.from(s, 'latin1').toString('base64');

describe('UTF-7 encoded words', () => {
  it('decodes a UTF-7 subject and display name, Q and B encoded', () => {
    const h = parseHeadersOnly(
      new TextEncoder().encode(
        `Subject: =?utf-7?Q?Gr+APwA3w-e_aus_K+APY-ln_+JgM-?=\r\nFrom: =?UTF-7?B?${b64('J+APw-rgen')}?= <j@example.test>\r\n\r\nx`,
      ),
    );
    expect(h.subject).toBe('Grüße aus Köln ☃');
    expect(h.from).toEqual([{ name: 'Jürgen', email: 'j@example.test' }]);
  });

  it('keeps "+-" as a plus sign and a lone plus as it is', () => {
    const h = parseHeadersOnly(new TextEncoder().encode('Subject: =?utf-7?Q?1_+-_1_+_x?=\r\n\r\nx'));
    expect(h.subject).toBe('1 + 1 + x');
  });
});
