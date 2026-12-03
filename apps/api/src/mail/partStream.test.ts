import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64Decoder,
  collect,
  etagMatches,
  openPartStream,
  type PartWindow,
  parseRange,
  pullStream,
  qpDecoder,
  type ReadWindow,
  resolveRange,
} from './partStream.ts';

const lines = (data: Uint8Array) =>
  new Uint8Array(Buffer.from(Buffer.from(data).toString('base64').replace(/.{76}/g, '$&\r\n'), 'latin1'));

/** A fake server holding one part, `wire`-encoded, answering partial FETCHes; it records each request. */
function server(
  data: Uint8Array,
  opts: { encoding?: string; binary?: boolean; ignoresPartial?: boolean; refusesBinary?: boolean } = {},
) {
  const encoding = opts.encoding ?? 'base64';
  const encoded =
    encoding === 'base64'
      ? lines(data)
      : encoding === 'quoted-printable'
        ? new Uint8Array(Buffer.from(qpEncode(data), 'latin1'))
        : data;
  const asked: Array<{ start: number; length: number; binary: boolean }> = [];
  const read: ReadWindow = async (start, length, o) => {
    asked.push({ start, length, binary: o.binary });
    if (o.binary && opts.refusesBinary) throw new Error('NO [UNKNOWN-CTE]');
    const binary = o.binary && opts.binary === true;
    const wire = binary ? data : encoded;
    const w: PartWindow = {
      bytes: opts.ignoresPartial ? wire.slice() : wire.slice(start, start + length),
      binary,
    };
    if (o.meta) w.meta = { type: 'application/octet-stream', encoding, size: encoded.byteLength };
    return w;
  };
  return { read, asked };
}

function qpEncode(data: Uint8Array): string {
  let out = '';
  let line = 0;
  for (const b of data) {
    const piece =
      b >= 33 && b <= 126 && b !== 61
        ? String.fromCharCode(b)
        : `=${b.toString(16).toUpperCase().padStart(2, '0')}`;
    if (line + piece.length > 75) {
      out += '=\r\n';
      line = 0;
    }
    out += piece;
    line += piece.length;
  }
  return out;
}

async function all(read: ReadWindow, o: Parameters<typeof openPartStream>[1] = {}) {
  const s = await openPartStream(read, { windowBytes: 1000, ...o });
  if (!s) return null;
  const out = await collect(s, Number.POSITIVE_INFINITY);
  return Buffer.from(out as Uint8Array);
}

describe('openPartStream', () => {
  const data = randomBytes(10_000);

  it.each([
    ['BINARY server', { binary: true }],
    ['base64 without BINARY', { binary: false }],
    ['server refusing FETCH BINARY', { refusesBinary: true }],
    ['quoted-printable', { encoding: 'quoted-printable' }],
    ['7bit sent as is', { encoding: '7bit' }],
    ['server ignoring the partial range', { ignoresPartial: true }],
  ])('gives the decoded bytes, a range of them, and learns the size (%s)', async (_name, opts) => {
    let size = -1;
    expect(await all(server(data, opts).read, { onSize: (n) => (size = n) })).toEqual(data);
    expect(size).toBe(data.byteLength);
    expect(await all(server(data, opts).read, { offset: 4321, limit: 2500 })).toEqual(
      data.subarray(4321, 6821),
    );
    expect(await all(server(data, opts).read, { offset: 9990 })).toEqual(data.subarray(9990));
    expect(await all(server(data, opts).read, { offset: 20_000 })).toEqual(Buffer.alloc(0));
  });

  it('jumps straight to the range on a BINARY server, decodes from the start without it', async () => {
    const bin = server(data, { binary: true });
    await all(bin.read, { offset: 5000, limit: 10 });
    expect(bin.asked).toEqual([{ start: 5000, length: 1000, binary: true }]);
    const plain = server(data);
    await all(plain.read, { offset: 5000, limit: 10 });
    // the first answer is encoded bytes at the wrong offset: read again from 0, stop once the range is out
    expect(plain.asked[0]).toEqual({ start: 5000, length: 1000, binary: true });
    expect(plain.asked[1]).toEqual({ start: 0, length: 1000, binary: false });
    expect(plain.asked.length).toBeLessThan(10);
  });

  it('answers null for a missing part', async () => {
    expect(await openPartStream(async () => null)).toBeNull();
  });

  it('pulls one window at a time, only as the consumer reads: memory stays bounded by a window', async () => {
    const big = randomBytes(8 * 1024 * 1024);
    const s = server(big, { binary: true });
    const stream = pullStream((await openPartStream(s.read, { windowBytes: 64 * 1024 })) as never);
    expect(s.asked).toHaveLength(1);
    const reader = stream.getReader();
    let largest = 0;
    let total = 0;
    for (let i = 0; i < 5; i++) {
      const { value } = await reader.read();
      largest = Math.max(largest, value?.byteLength ?? 0);
      total += value?.byteLength ?? 0;
    }
    // five chunks read: at most one window fetched ahead
    expect(s.asked.length).toBeLessThanOrEqual(6);
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      largest = Math.max(largest, value.byteLength);
      total += value.byteLength;
    }
    expect(total).toBe(big.byteLength);
    expect(largest).toBeLessThanOrEqual(64 * 1024);
    expect(s.asked).toHaveLength(big.byteLength / (64 * 1024) + 1);
  });

  it('stops reading the server when the consumer cancels', async () => {
    const s = server(randomBytes(100_000), { binary: true });
    const stream = pullStream((await openPartStream(s.read, { windowBytes: 1000 })) as never);
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();
    const n = s.asked.length;
    expect(n).toBeLessThanOrEqual(2);
  });

  it('collect refuses more than the limit', async () => {
    expect(await collect((await openPartStream(server(data).read)) as never, 100)).toBe('too_large');
  });
});

describe('decoders', () => {
  it('base64 across arbitrary window cuts, with or without padding', () => {
    const data = randomBytes(1001);
    const enc = lines(data);
    for (const cut of [1, 3, 77, 500]) {
      const d = base64Decoder();
      const parts: Buffer[] = [];
      for (let i = 0; i < enc.byteLength; i += cut) parts.push(Buffer.from(d.push(enc.subarray(i, i + cut))));
      parts.push(Buffer.from(d.end()));
      expect(Buffer.concat(parts)).toEqual(data);
    }
    const unpadded = base64Decoder();
    expect(Buffer.concat([unpadded.push(Buffer.from('aGk')), unpadded.end()]).toString()).toBe('hi');
  });

  it('quoted-printable: escapes and soft breaks split between windows, trailing spaces, bare LF', () => {
    const src = Buffer.from('caf=C3=A9 =\r\nau lait  \r\nline=\nnext =ZZ end=');
    for (const cut of [1, 2, 3, 7]) {
      const d = qpDecoder();
      const parts: Buffer[] = [];
      for (let i = 0; i < src.byteLength; i += cut) parts.push(Buffer.from(d.push(src.subarray(i, i + cut))));
      parts.push(Buffer.from(d.end()));
      expect(Buffer.concat(parts).toString('utf8')).toBe('café au lait\r\nlinenext =ZZ end=');
    }
  });
});

describe('ranges and validators', () => {
  it('parses one bytes range and refuses the rest', () => {
    expect(parseRange('bytes=0-99')).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=100-')).toEqual({ start: 100, end: null });
    expect(parseRange('bytes=-500')).toEqual({ suffix: 500 });
    for (const bad of [
      undefined,
      '',
      'bytes=5-1',
      'bytes=0-1,4-5',
      'items=0-1',
      'bytes=-',
      'bytes=-0',
      'bytes=a-b',
    ])
      expect(parseRange(bad)).toBeNull();
  });

  it('resolves against the size', () => {
    expect(resolveRange({ start: 0, end: 99 }, 50)).toEqual({ first: 0, last: 49 });
    expect(resolveRange({ start: 10, end: null }, 50)).toEqual({ first: 10, last: 49 });
    expect(resolveRange({ suffix: 500 }, 50)).toEqual({ first: 0, last: 49 });
    expect(resolveRange({ start: 50, end: null }, 50)).toBe('unsatisfiable');
    expect(resolveRange({ suffix: 1 }, 0)).toBe('unsatisfiable');
  });

  it('matches If-None-Match lists, weak tags and *', () => {
    expect(etagMatches('"a", W/"b"', '"b"')).toBe(true);
    expect(etagMatches('*', '"b"')).toBe(true);
    expect(etagMatches('"c"', '"b"')).toBe(false);
    expect(etagMatches(undefined, '"b"')).toBe(false);
  });
});
