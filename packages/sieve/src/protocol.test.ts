import { describe, expect, it } from 'vitest';
import { SieveError } from './errors.ts';
import {
  checkScriptName,
  encodeString,
  parseCapabilities,
  parseResponse,
  ResponseReader,
} from './protocol.ts';

const b = (s: string) => Buffer.from(s, 'utf8');

describe('parseResponse', () => {
  it('reads data lines and the status line', () => {
    const r = parseResponse(b('"a" ACTIVE\r\n"OK"\r\nOK "Listscripts completed."\r\n'));
    expect(r?.status).toBe('OK');
    expect(r?.text).toBe('Listscripts completed.');
    expect(r?.lines).toEqual([
      [
        { kind: 'string', value: 'a' },
        { kind: 'atom', value: 'ACTIVE' },
      ],
      // a script named "OK" is a data line, not the end of the response
      [{ kind: 'string', value: 'OK' }],
    ]);
  });

  it('returns null until the whole response is there, at every split point', () => {
    const full = b('{11}\r\nline1\r\n"x\\"\r\nOK (WARNINGS) {5}\r\nwarn!\r\n');
    for (let i = 0; i < full.length; i++) expect(parseResponse(full.subarray(0, i))).toBeNull();
    const r = parseResponse(full);
    expect(r?.lines[0]?.[0]).toEqual({ kind: 'string', value: 'line1\r\n"x\\"' });
    expect(r?.code).toBe('WARNINGS');
    expect(r?.text).toBe('warn!');
    expect(r?.consumed).toBe(full.length);
  });

  it('counts literal sizes in bytes, not characters', () => {
    const script = 'fileinto "Réception";\r\n';
    const res = b(`{${Buffer.byteLength(script)}}\r\n${script}\r\nOK\r\n`);
    expect(parseResponse(res)?.lines[0]?.[0]).toEqual({ kind: 'string', value: script });
  });

  it('decodes escapes in quoted strings', () => {
    expect(parseResponse(b('NO "a \\"b\\" \\\\ c"\r\n'))?.text).toBe('a "b" \\ c');
  });

  it('reads response codes with arguments', () => {
    const r = parseResponse(b('NO (QUOTA/MAXSIZE) "Too big"\r\n'));
    expect(r).toMatchObject({ status: 'NO', code: 'QUOTA/MAXSIZE', text: 'Too big' });
    const t = parseResponse(b('OK (TAG "abc") "done"\r\n'));
    expect(t).toMatchObject({ code: 'TAG', codeArgs: ['abc'] });
  });

  it('keeps the bytes after the response for the next one', () => {
    const r = parseResponse(b('OK\r\nNO "next"\r\n'));
    expect(r?.consumed).toBe(4);
  });

  it('refuses what is not ManageSieve', () => {
    expect(() => parseResponse(b('* OK IMAP4rev1 ready\r\n'))).toThrow(SieveError);
    expect(() => parseResponse(b('HELLO\r\n'))).toThrow(/unknown status/);
    expect(() => parseResponse(b('NO "broken\r\n"\r\n'))).toThrow(/line break/);
    expect(() => parseResponse(b('{x}\r\n'))).toThrow(/literal/);
  });

  it('refuses a literal above the limit before buffering it', () => {
    expect(() => parseResponse(b('{999999}\r\nabc'), 1000)).toThrow(/too large/);
  });
});

describe('parseCapabilities', () => {
  it('reads Dovecot Pigeonhole capabilities', () => {
    const r = parseResponse(
      b(
        '"IMPLEMENTATION" "Dovecot Pigeonhole"\r\n"SIEVE" "fileinto reject envelope Vacation date"\r\n' +
          '"NOTIFY" "mailto"\r\n"SASL" "plain login"\r\n"STARTTLS"\r\n"VERSION" "1.0"\r\n"MAXREDIRECTS" "4"\r\nOK "Ready."\r\n',
      ),
    );
    const caps = parseCapabilities(r?.lines ?? []);
    expect(caps).toMatchObject({
      implementation: 'Dovecot Pigeonhole',
      sieve: ['fileinto', 'reject', 'envelope', 'vacation', 'date'],
      sasl: ['PLAIN', 'LOGIN'],
      starttls: true,
      version: '1.0',
      maxRedirects: 4,
    });
  });
});

describe('encodeString', () => {
  it('quotes a short string and escapes quotes and backslashes', () => {
    expect(encodeString('a"b\\c').toString()).toBe('"a\\"b\\\\c"');
  });

  it('sends a string with a line break as a literal, so it cannot end the command', () => {
    expect(encodeString('x\r\nLOGOUT').toString()).toBe('{9+}\r\nx\r\nLOGOUT');
  });

  it('sends a long string as a literal with its byte length', () => {
    const s = 'é'.repeat(600);
    expect(encodeString(s).toString()).toBe(`{1200+}\r\n${s}`);
  });

  it('refuses NUL', () => {
    expect(() => encodeString('a\0b')).toThrow(SieveError);
  });
});

describe('checkScriptName', () => {
  it('accepts Unicode names and refuses control characters', () => {
    expect(() => checkScriptName('règles été')).not.toThrow();
    for (const bad of ['', 'a\r\nb', 'a\tb', 'a\u0085b', 'a\u2028b']) {
      expect(() => checkScriptName(bad)).toThrow(SieveError);
    }
    expect(() => checkScriptName('', { allowEmpty: true })).not.toThrow();
  });
});

describe('ResponseReader', () => {
  const list = Array.from({ length: 8_000 }, (_, i) => `"script ${i}"\r\n`).join('');

  it('reads no byte again because another one came', () => {
    const reader = new ResponseReader();
    reader.push(Buffer.from(list));
    expect(reader.next()).toBeNull();
    const from = performance.now();
    // the end of the answer, a byte at a time, line breaks included
    for (let i = 0; i < 20_000; i++) {
      reader.push(Buffer.from(i % 2 ? '\n' : '\r'));
      expect(reader.next()).toBeNull();
    }
    reader.push(Buffer.from('OK\r\n'));
    expect(reader.next()).toMatchObject({ status: 'OK', lines: { length: 8_000 } });
    expect(performance.now() - from).toBeLessThan(3_000);
  });

  it('waits for the whole literal of a script, however it is cut', () => {
    const script = 'keep;\n'.repeat(100_000);
    const bytes = Buffer.from(`{${script.length}}\r\n${script}\r\nOK (WARNINGS) "done"\r\n"next"\r\nNO\r\n`);
    const reader = new ResponseReader();
    let res: ReturnType<ResponseReader['next']> = null;
    for (let i = 0; i < bytes.length && !res; i += 7) {
      reader.push(bytes.subarray(i, i + 7));
      res = reader.next();
    }
    expect(res).toMatchObject({ status: 'OK', code: 'WARNINGS', text: 'done' });
    expect(res && 'lines' in res && res.lines).toEqual([[{ kind: 'string', value: script }]]);
  });

  it('gives up on a line made to be read again and again', () => {
    const reader = new ResponseReader();
    expect(() => {
      for (let i = 0; i < 100_000; i++) {
        reader.push(Buffer.from(`${'a '.repeat(500)}{1}\r\n`));
        reader.next();
        reader.push(Buffer.from('x'));
        reader.next();
      }
    }).toThrow(/too many pieces/);
    // What is held is that it gives up; the pieces before that take seconds on a small machine under load.
  }, 60_000);
});
