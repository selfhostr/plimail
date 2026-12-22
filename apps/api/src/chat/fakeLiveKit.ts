// A LiveKit server for the tests of the voice rooms: RoomService over Twirp JSON, with the checks of its admin
// tokens, and a helper that makes the signed webhooks LiveKit would send. Not used outside tests.
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signJwt, verifyJwt } from './livekit.ts';

export const FAKE_KEY = 'APItestkey';
export const FAKE_SECRET = 'a-throwaway-livekit-secret-of-at-least-32-chars';

export type FakeTrack = { sid: string; type: string; source: string; muted: boolean };
export type FakePerson = {
  sid: string;
  identity: string;
  name: string;
  joinedAt: string;
  tracks: FakeTrack[];
  attributes?: Record<string, string>;
};
export type FakeCall = { method: string; body: Record<string, unknown>; video: Record<string, unknown> };

export class FakeLiveKit {
  readonly calls: FakeCall[] = [];
  readonly rooms = new Map<string, Map<string, FakePerson>>();
  /** Calls whose token was refused: a test that expects none checks this. */
  badAuth = 0;
  /** Methods called with a token that lacks the grant LiveKit asks for. */
  readonly badGrant: string[] = [];
  /** Answers 503 to every call while set. */
  failing = false;
  /** A real LiveKit reports `num_participants` late (0 for a room that has people): ListRooms then says 0. */
  staleCounts = false;
  /** Methods that answer 503 while the rest works. */
  failMethods = new Set<string>();
  /** Never answers while set (a LiveKit that hangs). */
  hang = false;
  /** Each answer waits this many milliseconds. */
  delayMs = 0;
  origin = '';
  private server: Server | null = null;
  private seq = 0;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const handle = () => {
          const send = (status: number, body: unknown) =>
            res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
          const method = /\/twirp\/livekit\.RoomService\/(\w+)$/.exec(req.url ?? '')?.[1] ?? '';
          const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
          const claims = verifyJwt(FAKE_SECRET, token);
          const exp = typeof claims?.exp === 'number' ? claims.exp : 0;
          if (!claims || claims.iss !== FAKE_KEY || exp < Date.now() / 1000) {
            this.badAuth++;
            return send(401, { code: 'unauthenticated', msg: 'invalid token' });
          }
          if (this.hang) return;
          if (this.failing || this.failMethods.has(method))
            return send(503, { code: 'unavailable', msg: 'down' });
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
          const video = (claims.video ?? {}) as Record<string, unknown>;
          const room = typeof body.room === 'string' ? body.room : '';
          // The grants LiveKit's RoomService asks for: roomCreate (CreateRoom, DeleteRoom), roomList (ListRooms),
          // roomAdmin on that room (the others).
          const needs: Record<string, string> = {
            CreateRoom: 'roomCreate',
            DeleteRoom: 'roomCreate',
            ListRooms: 'roomList',
          };
          const grant = needs[method] ?? 'roomAdmin';
          const have = video[grant] === true && (grant !== 'roomAdmin' || video.room === room);
          if (!have) {
            this.badGrant.push(method);
            return send(401, { code: 'unauthenticated', msg: 'permissions denied' });
          }
          this.calls.push({ method, body, video });
          const people = this.rooms.get(room);
          switch (method) {
            case 'ListRooms':
              return send(200, {
                rooms: [...this.rooms].map(([name, p]) => ({
                  name,
                  numParticipants: this.staleCounts ? 0 : p.size,
                })),
              });
            case 'ListParticipants':
              return people
                ? send(200, { participants: [...people.values()] })
                : send(404, { code: 'not_found' });
            case 'RemoveParticipant': {
              const gone = people?.delete(String(body.identity));
              return gone ? send(200, {}) : send(404, { code: 'not_found' });
            }
            case 'MutePublishedTrack': {
              const person = people?.get(String(body.identity));
              const track = person?.tracks.find((t) => t.sid === body.track_sid);
              if (!track) return send(404, { code: 'not_found' });
              track.muted = body.muted === true;
              return send(200, { track });
            }
            case 'DeleteRoom':
              return this.rooms.delete(room) ? send(200, {}) : send(404, { code: 'not_found' });
            case 'CreateRoom':
              return send(200, { name: body.name });
            default:
              return send(404, { code: 'bad_route' });
          }
        };
        if (this.delayMs > 0) setTimeout(handle, this.delayMs);
        else handle();
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  called(method: string): FakeCall[] {
    return this.calls.filter((c) => c.method === method);
  }

  /** Puts someone in a room, as LiveKit would when they connect; returns what its webhook carries. */
  add(
    room: string,
    identity: string,
    opts: {
      name?: string;
      mic?: boolean;
      sid?: string;
      joinedAt?: number;
      attributes?: Record<string, string>;
    } = {},
  ): FakePerson {
    const n = ++this.seq;
    const person: FakePerson = {
      attributes: opts.attributes ?? {},
      sid: opts.sid ?? `PA_${n}`,
      identity,
      name: opts.name ?? identity,
      joinedAt: String(opts.joinedAt ?? Math.floor(Date.now() / 1000)),
      tracks:
        opts.mic === false ? [] : [{ sid: `TR_${n}`, type: 'AUDIO', source: 'MICROPHONE', muted: false }],
    };
    const people = this.rooms.get(room) ?? new Map<string, FakePerson>();
    people.set(identity, person);
    this.rooms.set(room, people);
    return person;
  }
}

/** The body and `Authorization` header of a webhook as LiveKit makes them. */
export function webhook(
  event: string,
  room: string,
  extra: { participant?: unknown; track?: unknown } = {},
  opts: { secret?: string; key?: string; exp?: number; hash?: string; now?: number } = {},
): { body: string; headers: Record<string, string> } {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const body = JSON.stringify({
    event,
    room: { name: room, sid: 'RM_1' },
    ...extra,
    id: `EV_${now}`,
    createdAt: String(now),
  });
  const token = signJwt(opts.secret ?? FAKE_SECRET, {
    iss: opts.key ?? FAKE_KEY,
    nbf: now,
    exp: opts.exp ?? now + 300,
    sha256: opts.hash ?? createHash('sha256').update(body).digest('base64'),
  });
  return { body, headers: { authorization: token, 'content-type': 'application/webhook+json' } };
}
