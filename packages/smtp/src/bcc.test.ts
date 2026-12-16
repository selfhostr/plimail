import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildMessage,
  forwardedMessageAttachment,
  type HtmlTools,
  type Identity,
  renderRaw,
  withoutBcc,
} from './compose.ts';
import { createSmtpTransport } from './guard.ts';
import { type SendInput, validateSendInput } from './input.ts';

// Blind copies stay blind: the Bcc header of the user's own Sent copy never reaches the recipients of a
// forward, and what goes over SMTP never carries a Bcc header (the envelope alone names the blind copies).

const html: HtmlTools = { sanitizeCompose: (h) => h, toText: (h) => h.replace(/<[^>]+>/g, '') };
const me: Identity = {
  fromName: 'Ann',
  fromEmail: 'ann@example.test',
  replyTo: null,
  signature: null,
  plaintextEmail: false,
};

/** The Sent copy of an earlier message, as the mail server gives it back: Bcc header kept. */
const SENT_COPY = [
  'From: Ann <ann@example.test>',
  'To: Bob <bob@example.test>',
  'Bcc: Secret One <secret1@example.test>,',
  ' secret2@example.test',
  'Subject: plans',
  'resent-bcc:   secret3@example.test',
  'Message-ID: <old@example.test>',
  '',
  'Bcc: this line is body text and stays',
  '',
].join('\r\n');

/** Every attachment of a rendered message, decoded. */
function decodedParts(raw: string): string[] {
  const out: string[] = [];
  for (const m of raw.matchAll(
    /Content-Transfer-Encoding: (\S+)\r\n(?:[^\r\n]+\r\n)*\r\n([\s\S]*?)\r\n--/g,
  )) {
    const [, cte, body] = m;
    out.push(
      cte?.toLowerCase() === 'base64' ? Buffer.from(body ?? '', 'base64').toString('latin1') : (body ?? ''),
    );
  }
  return out;
}

describe('withoutBcc', () => {
  it('drops Bcc and Resent-Bcc with their folded lines and keeps every other byte', () => {
    const out = withoutBcc(Buffer.from(SENT_COPY, 'latin1')).toString('latin1');
    expect(out).toBe(
      [
        'From: Ann <ann@example.test>',
        'To: Bob <bob@example.test>',
        'Subject: plans',
        'Message-ID: <old@example.test>',
        '',
        'Bcc: this line is body text and stays',
        '',
      ].join('\r\n'),
    );
  });

  it('handles LF line ends, a Bcc last in the header and a source without a body', () => {
    expect(withoutBcc(Buffer.from('To: b@x\nBCC : s@x\n\nbody\n')).toString()).toBe('To: b@x\n\nbody\n');
    expect(withoutBcc(Buffer.from('To: b@x\r\nBcc: s@x\r\n')).toString()).toBe('To: b@x\r\n');
  });

  it('returns the same buffer when there is nothing to drop', () => {
    const raw = Buffer.from('To: b@x\r\nX-Bcc-Count: 2\r\nSubject: s\r\n\r\nBcc: body\r\n');
    expect(withoutBcc(raw)).toBe(raw);
  });

  it('keeps 8-bit bytes as they were', () => {
    const raw = Buffer.concat([
      Buffer.from('Subject: caf\xe9\r\nBcc: s@x\r\n\r\n', 'latin1'),
      Buffer.from([0xc3, 0xa9, 0xff, 0x00]),
    ]);
    const out = withoutBcc(raw);
    expect(
      out.equals(
        Buffer.concat([
          Buffer.from('Subject: caf\xe9\r\n\r\n', 'latin1'),
          Buffer.from([0xc3, 0xa9, 0xff, 0x00]),
        ]),
      ),
    ).toBe(true);
  });
});

describe('forward as attachment', () => {
  it('attaches the Sent copy without its Bcc header', async () => {
    const fwd = forwardedMessageAttachment('plans', Buffer.from(SENT_COPY, 'latin1'));
    expect(fwd.content.toString('latin1').split('\r\n\r\n')[0]).not.toMatch(/^(resent-)?bcc/im);
    const built = buildMessage(validateSendInput({ accountId: 'a', to: ['carol@example.test'] }), me, html, [
      fwd,
    ]);
    const raw = (await renderRaw(built.mail)).toString('latin1');
    const attached = decodedParts(raw).find((p) => p.includes('Message-ID: <old@example.test>'));
    expect(attached).toBeDefined();
    expect(attached).not.toMatch(/secret[123]@/);
    expect(raw).not.toMatch(/secret[123]@/);
  });
});

describe('recipient cap on what is handed to SMTP', () => {
  const input = (n: number): SendInput => ({
    ...validateSendInput({ accountId: 'a', to: ['b@example.test'] }),
    to: Array.from({ length: n }, (_, i) => `r${i}@example.test`),
  });

  it('refuses more than 100 envelope recipients even when the input skipped the check', () => {
    expect(() => buildMessage(input(100), me, html)).not.toThrow();
    expect(() => buildMessage(input(101), me, html)).toThrow('Too many recipients (max 100)');
    // A draft is never sent: it may hold more while the user edits.
    expect(() => buildMessage(input(101), me, html, [], { draft: true })).not.toThrow();
  });
});

// ── A minimal SMTP server: records the envelope and the DATA of each session ────────────────────────

type Session = { from: string; rcpt: string[]; data: string };

function smtpMock(): Promise<{ port: number; sessions: Session[]; server: Server }> {
  const sessions: Session[] = [];
  const server = createServer((socket: Socket) => {
    const s: Session = { from: '', rcpt: [], data: '' };
    let buffer = '';
    let inData = false;
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply('220 mock ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          s.data = buffer.slice(0, end + 2);
          buffer = buffer.slice(end + 5);
          inData = false;
          sessions.push(s);
          reply('250 queued');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl < 0) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO') reply('250 mock');
        else if (verb === 'MAIL') {
          s.from = /<([^>]*)>/.exec(line)?.[1] ?? '';
          reply('250 ok');
        } else if (verb === 'RCPT') {
          s.rcpt.push(/<([^>]*)>/.exec(line)?.[1] ?? '');
          reply('250 ok');
        } else if (verb === 'DATA') {
          inData = true;
          reply('354 go');
        } else if (verb === 'QUIT') {
          reply('221 bye');
          socket.end();
          return;
        } else reply('250 ok');
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ port: typeof address === 'object' && address ? address.port : 0, sessions, server });
    }),
  );
}

describe('over SMTP', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  it('sends no Bcc header, names the blind copies in the envelope only, and forwards without the old Bcc', async () => {
    const mock = await smtpMock();
    server = mock.server;
    const fwd = forwardedMessageAttachment('plans', Buffer.from(SENT_COPY, 'latin1'));
    const built = buildMessage(
      validateSendInput({
        accountId: 'a',
        to: ['Carol <carol@example.test>'],
        cc: ['dan@example.test'],
        bcc: ['Hidden <hidden@example.test>'],
        subject: 'Fwd: plans',
        body: 'see attached',
      }),
      me,
      html,
      [fwd],
    );
    // The Sent copy keeps the new Bcc; the wire copy does not.
    expect((await renderRaw(built.mail)).toString('latin1')).toMatch(/^Bcc: Hidden <hidden@example\.test>$/m);

    const transport = createSmtpTransport({
      host: '127.0.0.1',
      port: mock.port,
      secure: false,
      ignoreTLS: true,
    });
    try {
      await transport.sendMail(built.mail);
    } finally {
      transport.close();
    }
    expect(mock.sessions).toHaveLength(1);
    const [session] = mock.sessions;
    expect(session?.from).toBe('ann@example.test');
    expect(session?.rcpt).toEqual(['carol@example.test', 'dan@example.test', 'hidden@example.test']);
    const data = session?.data ?? '';
    const head = data.slice(0, data.indexOf('\r\n\r\n'));
    expect(head).not.toMatch(/^bcc:/im);
    expect(data).not.toMatch(/hidden@example\.test/);
    const decoded = decodedParts(data).join('\n');
    expect(decoded).toContain('Message-ID: <old@example.test>');
    expect(`${data}\n${decoded}`).not.toMatch(/secret[123]@/);
  });
});
