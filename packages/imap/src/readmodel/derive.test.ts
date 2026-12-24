import { describe, expect, it } from 'vitest';
import { deliveryAddresses } from './derive.ts';

const header = (value: string) => Buffer.from(`Delivered-To: ${value}\r\nSubject: x\r\n\r\n`, 'latin1');

describe('deliveryAddresses', () => {
  it('reads bare, angled, named and quoted entries, lower case, once each', () => {
    expect(
      deliveryAddresses(
        header('A@x.ch, <B@x.ch>, "Last, First" <c@x.ch> , Name <a@x.ch>, nobody, <>, <none>'),
      ),
    ).toEqual(['a@x.ch', 'b@x.ch', 'c@x.ch']);
  });

  it('takes no text longer than an address can be', () => {
    expect(deliveryAddresses(header(`<${'a'.repeat(400)}@x.ch>, ok@x.ch`))).toEqual(['ok@x.ch']);
  });

  // The header of a stranger's mail, read at the sync before anybody opens it.
  it.each(['<', '<a', '< ', '> ', '<>', '"', '",', ',', ' ', '@', '<a@b> '])(
    'reads a header made of %j repeated in linear time, folded or not',
    (token) => {
      const long = token.repeat(Math.ceil(2_000_000 / token.length));
      const folded = (long.slice(0, 1_000_000).match(/.{1,900}/g) ?? []).join('\r\n ');
      for (const value of [long, folded]) {
        const start = performance.now();
        deliveryAddresses(header(value));
        // 100 KB took 11 s when each "<" started again; the limit leaves room for a loaded machine.
        expect(performance.now() - start).toBeLessThan(3_000);
      }
    },
    20_000,
  );
});
