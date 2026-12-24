// A ManageSieve client (RFC 5804). Written here rather than taken from npm: the published clients
// are young, single-maintainer, or treat STARTTLS as optional.
//
// The password leaves only over TLS, unless core's `plainTextAllowed` lets this account do without (the same
// rule as IMAP). Every read has a deadline; a session that fails or times out is destroyed,
// never logged out, since a hung transport cannot be talked out of. Commands run one at a time.
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP, Socket } from 'node:net';
import { type TLSSocket, connect as tlsConnect } from 'node:tls';
import { isBlockedAddress, isMetadataAddress, plainTextAllowed } from '@plimail/core';
import type { HostPolicy } from '@plimail/imap';
import { SieveError } from './errors.ts';
import {
  type Capabilities,
  checkScriptName,
  encodeString,
  parseCapabilities,
  type Response,
  ResponseReader,
} from './protocol.ts';

export const MANAGESIEVE_PORT = 4190;
const DEFAULT_TIMEOUT_MS = 15_000;
/** Largest response accepted: well above any script a server stores (Dovecot's default limit is 1 MiB). */
const DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** Every answer but a script: the capabilities, the list of scripts (thousands of them), a status line. */
const SHORT_RESPONSE_BYTES = 256 * 1024;
/** A session is up to ten commands; its connection, and the lock of the account, are held until its end. */
const SESSION_MS = 60_000;

export type Address = { address: string; family: number };
export type Lookup = (host: string) => Promise<Address[]>;

export type ManageSieveOptions = {
  host: string;
  port?: number;
  /** `starttls` (default): plain TCP upgraded with STARTTLS. `implicit`: TLS from the first byte. */
  tls?: 'starttls' | 'implicit';
  user: string;
  pass: string;
  /** Authorization identity for SASL PLAIN (admin acting for a user); usually left out. */
  authzid?: string;
  /** Same rules as IMAP: skipped certificate checks and plain text (core's `plainTextAllowed`). */
  policy?: HostPolicy;
  /** Skip certificate checks; honoured only when the policy also allows insecure TLS. */
  skipTlsVerify?: boolean;
  /** Deadline of the connection and of each command. */
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Deadline of the whole session, whatever each command took. */
  sessionMs?: number;
  lookup?: Lookup;
  /** Extra trusted CA certificates (tests, private CAs). */
  ca?: string | Buffer | Array<string | Buffer>;
};

export type ScriptInfo = { name: string; active: boolean };

const defaultLookup: Lookup = (host) => dnsLookup(host, { all: true, verbatim: true });

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A SASL continuation: the server wants more data before it answers AUTHENTICATE. */
type Challenge = { challenge: string };

/** Reads responses from one socket (then from its TLS replacement after STARTTLS). */
class Wire {
  socket: Socket;
  private readonly reader = new ResponseReader();
  private waiter: {
    resolve: (r: Response | Challenge) => void;
    reject: (e: SieveError) => void;
    sasl: boolean;
    maxBytes: number;
  } | null = null;
  private failure: SieveError | null = null;
  private readonly maxBytes: number;
  /** When the whole session has to be over. */
  private readonly until: number;
  private readonly onData = (chunk: Buffer) => this.data(chunk);
  private readonly onError = (err: Error) =>
    this.fail(new SieveError('closed', `ManageSieve connection error: ${err.message}`, { cause: err }));
  private readonly onClose = () =>
    this.fail(new SieveError('closed', 'ManageSieve server closed the connection'));

  constructor(socket: Socket, maxBytes: number, until: number) {
    this.socket = socket;
    this.maxBytes = maxBytes;
    this.until = until;
    this.attach(socket);
  }

  private attach(socket: Socket) {
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  /**
   * Stops reading the plain socket so TLS can take it over. Bytes the server sent after its
   * STARTTLS OK would be read as if they came over TLS (command injection), so they are refused.
   */
  release(): Socket {
    if (this.reader.pending > 0) {
      this.fail(new SieveError('protocol', 'ManageSieve server sent data before the TLS handshake'));
      throw this.failure;
    }
    this.socket.off('data', this.onData);
    this.socket.off('close', this.onClose);
    // the raw socket keeps its error listener: an unhandled 'error' would take the process down
    return this.socket;
  }

  adopt(socket: Socket) {
    this.socket = socket;
    this.attach(socket);
  }

  get failed(): SieveError | null {
    return this.failure;
  }

  private data(chunk: Buffer) {
    if (this.failure) return;
    this.reader.push(chunk);
    this.pump();
  }

  private pump() {
    const max = this.waiter?.maxBytes ?? this.maxBytes;
    if (this.waiter && this.reader.pending > 0) {
      let res: Response | Challenge | null;
      try {
        res = this.reader.next(max, this.waiter.sasl);
      } catch (err) {
        this.fail(err instanceof SieveError ? err : new SieveError('protocol', errText(err)));
        return;
      }
      if (res) {
        if ('status' in res && res.status === 'BYE') {
          this.fail(
            new SieveError('closed', res.text || 'ManageSieve server ended the session', {
              serverCode: res.code,
            }),
          );
          return;
        }
        const w = this.waiter;
        this.waiter = null;
        w.resolve(res);
        return;
      }
    }
    if (this.reader.pending > max + 64 * 1024)
      this.fail(new SieveError('protocol', 'ManageSieve response too large'));
  }

  /** The next response, or a SieveError; a deadline that passes destroys the connection. */
  read(timeoutMs: number, maxBytes = SHORT_RESPONSE_BYTES): Promise<Response> {
    return this.wait(timeoutMs, false, Math.min(maxBytes, this.maxBytes)) as Promise<Response>;
  }

  /** The answer to AUTHENTICATE: its final response, or a continuation from the server. */
  readAuth(timeoutMs: number): Promise<Response | Challenge> {
    return this.wait(timeoutMs, true, Math.min(SHORT_RESPONSE_BYTES, this.maxBytes));
  }

  private wait(commandMs: number, sasl: boolean, maxBytes: number): Promise<Response | Challenge> {
    if (this.failure) return Promise.reject(this.failure);
    const timeoutMs = Math.max(0, Math.min(commandMs, this.until - Date.now()));
    return new Promise<Response | Challenge>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(
          new SieveError(
            'timeout',
            `ManageSieve server did not answer within ${Math.round(timeoutMs / 1000)}s`,
          ),
        );
      }, timeoutMs);
      this.waiter = {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
        sasl,
        maxBytes,
      };
      this.pump();
    });
  }

  write(data: Buffer) {
    if (this.failure) throw this.failure;
    this.socket.write(data);
  }

  fail(err: SieveError) {
    if (!this.failure) this.failure = err;
    this.socket.destroy();
    const w = this.waiter;
    this.waiter = null;
    w?.reject(this.failure);
  }
}

export class ManageSieveSession {
  private wire: Wire;
  private caps: Capabilities;
  private readonly timeoutMs: number;
  private queue: Promise<unknown> = Promise.resolve();
  private ended = false;

  /** @internal Built by `openManageSieve`. */
  constructor(wire: Wire, caps: Capabilities, timeoutMs: number) {
    this.wire = wire;
    this.caps = caps;
    this.timeoutMs = timeoutMs;
  }

  get capabilities(): Capabilities {
    return this.caps;
  }

  /** Whether the session can still be used. */
  get usable(): boolean {
    return !this.ended && !this.wire.failed;
  }

  /** Runs one command; an answer other than OK throws `rejected` with the server's code and text. */
  private command(parts: Array<string | Buffer>, what: string, maxBytes?: number): Promise<Response> {
    const run = async () => {
      if (this.ended) throw new SieveError('closed', 'ManageSieve session already closed');
      const line = Buffer.concat([
        ...parts.flatMap((p, i) => [
          ...(i ? [Buffer.from(' ')] : []),
          typeof p === 'string' ? Buffer.from(p) : p,
        ]),
        Buffer.from('\r\n'),
      ]);
      this.wire.write(line);
      const res = await this.wire.read(this.timeoutMs, maxBytes);
      if (res.status !== 'OK') {
        throw new SieveError('rejected', res.text || `${what} was refused`, { serverCode: res.code });
      }
      return res;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async capability(): Promise<Capabilities> {
    const res = await this.command(['CAPABILITY'], 'CAPABILITY');
    this.caps = parseCapabilities(res.lines);
    return this.caps;
  }

  async listScripts(): Promise<ScriptInfo[]> {
    const res = await this.command(['LISTSCRIPTS'], 'LISTSCRIPTS');
    const out: ScriptInfo[] = [];
    for (const line of res.lines) {
      const [name, flag] = line;
      if (name?.kind !== 'string') throw new SieveError('protocol', 'LISTSCRIPTS line without a script name');
      out.push({ name: name.value, active: flag?.kind === 'atom' && flag.value.toUpperCase() === 'ACTIVE' });
    }
    return out;
  }

  /** The script's text; `rejected` with serverCode `NONEXISTENT` when there is none. */
  async getScript(name: string): Promise<string> {
    checkScriptName(name);
    const res = await this.command(['GETSCRIPT', encodeString(name)], 'GETSCRIPT', Number.POSITIVE_INFINITY);
    const first = res.lines[0]?.[0];
    if (first?.kind !== 'string') throw new SieveError('protocol', 'GETSCRIPT answered without the script');
    return first.value;
  }

  /** Stores a script (the server checks it first and refuses an invalid one with `rejected`). */
  async putScript(name: string, content: string): Promise<{ warnings: string | null }> {
    checkScriptName(name);
    const res = await this.command(['PUTSCRIPT', encodeString(name), literalOf(content)], 'PUTSCRIPT');
    return { warnings: res.code === 'WARNINGS' ? res.text : null };
  }

  /**
   * Whether the server has CHECKSCRIPT: it came with RFC 5804, which servers announce with VERSION.
   * An older server answers it with NO; PUTSCRIPT still refuses an invalid script there.
   */
  get canCheckScript(): boolean {
    return this.caps.version !== null;
  }

  /** Checks a script without storing it; an invalid one throws `rejected` with the server's error. */
  async checkScript(content: string): Promise<{ warnings: string | null }> {
    const res = await this.command(['CHECKSCRIPT', literalOf(content)], 'CHECKSCRIPT');
    return { warnings: res.code === 'WARNINGS' ? res.text : null };
  }

  /** Makes `name` the active script, or none with null. */
  async setActive(name: string | null): Promise<void> {
    checkScriptName(name ?? '', { allowEmpty: true });
    await this.command(['SETACTIVE', encodeString(name ?? '')], 'SETACTIVE');
  }

  /** Deletes a script; the active one is refused by the server (`rejected`, serverCode `ACTIVE`). */
  async deleteScript(name: string): Promise<void> {
    checkScriptName(name);
    await this.command(['DELETESCRIPT', encodeString(name)], 'DELETESCRIPT');
  }

  async renameScript(from: string, to: string): Promise<void> {
    checkScriptName(from);
    checkScriptName(to);
    await this.command(['RENAMESCRIPT', encodeString(from), encodeString(to)], 'RENAMESCRIPT');
  }

  /** Whether a script of `size` bytes fits; false on a QUOTA answer, any other refusal throws. */
  async haveSpace(name: string, size: number): Promise<boolean> {
    checkScriptName(name);
    if (!Number.isSafeInteger(size) || size < 0)
      throw new SieveError('invalid_argument', 'Invalid script size');
    try {
      await this.command(['HAVESPACE', encodeString(name), String(size)], 'HAVESPACE');
      return true;
    } catch (err) {
      if (err instanceof SieveError && err.code === 'rejected' && err.serverCode?.startsWith('QUOTA'))
        return false;
      throw err;
    }
  }

  async noop(): Promise<void> {
    await this.command(['NOOP'], 'NOOP');
  }

  /** LOGOUT when the session is healthy, then the socket is closed in every case. */
  async logout(): Promise<void> {
    const run = async () => {
      if (this.ended) return;
      try {
        if (!this.wire.failed) {
          this.wire.write(Buffer.from('LOGOUT\r\n'));
          await this.wire.read(Math.min(this.timeoutMs, 5000)).catch(() => {});
        }
      } finally {
        this.close();
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Destroys the connection without a word. */
  close(): void {
    this.ended = true;
    this.wire.socket.destroy();
  }
}

/** Script content always travels as a literal: it holds line breaks and must arrive byte for byte. */
function literalOf(content: string): Buffer {
  if (typeof content !== 'string') throw new SieveError('invalid_argument', 'Script content must be text');
  if (content.includes('\0')) throw new SieveError('invalid_argument', 'A script cannot contain NUL');
  const bytes = Buffer.from(content, 'utf8');
  return Buffer.concat([Buffer.from(`{${bytes.length}+}\r\n`), bytes]);
}

async function resolve(host: string, policy: HostPolicy, lookup: Lookup): Promise<Address[]> {
  const literal = isIP(host);
  let addresses: Address[];
  try {
    addresses = literal ? [{ address: host, family: literal }] : await lookup(host);
  } catch (err) {
    throw new SieveError('unreachable', `ManageSieve host ${host} did not resolve: ${errText(err)}`, {
      cause: err,
    });
  }
  if (addresses.length === 0) throw new SieveError('unreachable', `ManageSieve host ${host} did not resolve`);
  if (!policy.allowPrivateHosts && addresses.some((a) => isBlockedAddress(a.address))) {
    throw new SieveError('host_refused', `ManageSieve host ${host} resolves to a private address`);
  }
  if (addresses.some((a) => isMetadataAddress(a.address))) {
    throw new SieveError('host_refused', `${host} is not a mail server address`);
  }
  return addresses;
}

type TlsParams = {
  servername: string | undefined;
  host: string;
  rejectUnauthorized: boolean;
  ca: ManageSieveOptions['ca'];
};

/**
 * The certificate is checked against the name the account gives (`servername`), not the pinned
 * address; for an IP literal, against that IP.
 */
function tlsOptions(p: TlsParams) {
  return {
    ...(p.servername ? { servername: p.servername } : { host: p.host }),
    rejectUnauthorized: p.rejectUnauthorized,
    ...(p.ca ? { ca: p.ca } : {}),
  };
}

/** A TCP (or implicit TLS) connection to one address, within the deadline. */
function dial(
  address: string,
  port: number,
  implicit: boolean,
  tlsP: TlsParams,
  timeoutMs: number,
): Promise<Socket> {
  return new Promise<Socket>((resolveDial, reject) => {
    let tcpUp = false;
    const socket: Socket = implicit
      ? tlsConnect({ ...tlsOptions(tlsP), host: address, port })
      : new Socket().connect({ host: address, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(
        new SieveError(
          'timeout',
          `No answer from ManageSieve at ${tlsP.host}:${port} within ${timeoutMs / 1000}s`,
        ),
      );
    }, timeoutMs);
    socket.once('connect', () => {
      tcpUp = true;
      if (!implicit) {
        clearTimeout(timer);
        socket.removeAllListeners('error');
        resolveDial(socket);
      }
    });
    if (implicit) {
      socket.once('secureConnect', () => {
        clearTimeout(timer);
        socket.removeAllListeners('error');
        resolveDial(socket);
      });
    }
    socket.once('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      socket.destroy();
      reject(
        implicit && tcpUp
          ? new SieveError('tls_failed', `TLS with ${tlsP.host} failed: ${err.message}`, { cause: err })
          : new SieveError(
              'unreachable',
              `No ManageSieve server on ${tlsP.host}:${port}: ${err.code ?? err.message}`,
              {
                cause: err,
              },
            ),
      );
    });
  });
}

function upgrade(raw: Socket, tlsP: TlsParams, timeoutMs: number): Promise<TLSSocket> {
  return new Promise<TLSSocket>((resolveTls, reject) => {
    const secure = tlsConnect({ socket: raw, ...tlsOptions(tlsP) });
    const timer = setTimeout(() => {
      secure.destroy();
      reject(
        new SieveError(
          'timeout',
          `TLS handshake with ${tlsP.host} did not finish within ${timeoutMs / 1000}s`,
        ),
      );
    }, timeoutMs);
    secure.once('secureConnect', () => {
      clearTimeout(timer);
      secure.removeAllListeners('error');
      resolveTls(secure);
    });
    secure.once('error', (err) => {
      clearTimeout(timer);
      secure.destroy();
      reject(new SieveError('tls_failed', `TLS with ${tlsP.host} failed: ${err.message}`, { cause: err }));
    });
  });
}

/**
 * Opens an authenticated session: connect (to the address the policy checked, not a second DNS
 * answer), TLS (implicit, or STARTTLS which is then required unless plain text is allowed), the
 * capabilities read again over TLS, SASL PLAIN, and a final CAPABILITY. Any failure destroys the
 * socket and throws a SieveError.
 */
export async function openManageSieve(opts: ManageSieveOptions): Promise<ManageSieveSession> {
  const policy = opts.policy ?? {};
  const port = opts.port ?? MANAGESIEVE_PORT;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const until = Date.now() + (opts.sessionMs ?? SESSION_MS);
  const implicit = opts.tls === 'implicit';
  const tlsP: TlsParams = {
    servername: isIP(opts.host) ? undefined : opts.host,
    host: opts.host,
    rejectUnauthorized: !(policy.allowInsecureTls && opts.skipTlsVerify),
    ca: opts.ca,
  };
  const addresses = await resolve(opts.host, policy, opts.lookup ?? defaultLookup);

  let plainOk = false;
  let socket: Socket | null = null;
  let lastErr: unknown = null;
  for (const a of addresses) {
    try {
      socket = await dial(a.address, port, implicit, tlsP, timeoutMs);
      plainOk = plainTextAllowed(policy, opts, [a.address]);
      break;
    } catch (err) {
      lastErr = err;
      // only an unreachable address is worth another; TLS or a timeout would fail the same way
      if (!(err instanceof SieveError) || err.code !== 'unreachable') throw err;
    }
  }
  if (!socket) throw lastErr;

  const wire = new Wire(socket, opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES, until);
  try {
    let greeting = await wire.read(timeoutMs);
    if (greeting.status !== 'OK')
      throw new SieveError('closed', greeting.text || 'ManageSieve greeting refused');
    let caps = parseCapabilities(greeting.lines);
    let secure = implicit;

    if (!implicit) {
      if (caps.starttls) {
        wire.write(Buffer.from('STARTTLS\r\n'));
        const res = await wire.read(timeoutMs);
        if (res.status !== 'OK') {
          throw new SieveError('tls_failed', res.text || 'STARTTLS refused', { serverCode: res.code });
        }
        wire.adopt(await upgrade(wire.release(), tlsP, timeoutMs));
        // RFC 5804 2.2: the server sends its capabilities again; the plain-text ones are discarded
        greeting = await wire.read(timeoutMs);
        if (greeting.status !== 'OK')
          throw new SieveError('closed', greeting.text || 'ManageSieve refused after TLS');
        caps = parseCapabilities(greeting.lines);
        secure = true;
      } else if (!plainOk) {
        throw new SieveError(
          'no_starttls',
          `${opts.host} offers ManageSieve without STARTTLS; plain text is disabled`,
        );
      }
    }
    if (!secure && !plainOk) {
      throw new SieveError('no_starttls', 'Plain-text ManageSieve is disabled by the administrator');
    }
    if (!caps.sasl.includes('PLAIN')) {
      throw new SieveError('no_plain', `${opts.host} does not offer SASL PLAIN for ManageSieve`);
    }

    const token = Buffer.from(`${opts.authzid ?? ''}\0${opts.user}\0${opts.pass}`, 'utf8').toString('base64');
    wire.write(
      Buffer.concat([Buffer.from('AUTHENTICATE "PLAIN" '), encodeString(token), Buffer.from('\r\n')]),
    );
    const auth = await wire.readAuth(timeoutMs);
    if ('challenge' in auth) {
      // PLAIN sends everything in the initial response, so there is nothing to answer: cancel
      // (RFC 5804 2.1) and fail now rather than wait for the deadline
      wire.write(Buffer.from('"*"\r\n'));
      await wire.readAuth(Math.min(timeoutMs, 2000)).catch(() => {});
      throw new SieveError(
        'auth_failed',
        `${opts.host} asked for more SASL data than PLAIN carries; the login was cancelled`,
      );
    }
    if (auth.status !== 'OK') {
      throw new SieveError('auth_failed', auth.text || 'The ManageSieve server refused the login', {
        serverCode: auth.code,
      });
    }
    const session = new ManageSieveSession(wire, caps, timeoutMs);
    try {
      await session.capability();
    } catch (err) {
      // a server older than RFC 5804 (no VERSION) may not know CAPABILITY: the greeting's stand
      if (caps.version !== null || !(err instanceof SieveError) || err.code !== 'rejected') throw err;
    }
    return session;
  } catch (err) {
    wire.fail(err instanceof SieveError ? err : new SieveError('protocol', errText(err), { cause: err }));
    throw err instanceof SieveError ? err : wire.failed;
  }
}

/** Runs `fn` on a fresh session, then logs out; a session that failed is destroyed instead. */
export async function withManageSieve<T>(
  opts: ManageSieveOptions,
  fn: (session: ManageSieveSession) => Promise<T>,
): Promise<T> {
  const session = await openManageSieve(opts);
  let result: T;
  try {
    result = await fn(session);
  } catch (err) {
    session.close();
    throw err;
  }
  await session.logout();
  return result;
}
