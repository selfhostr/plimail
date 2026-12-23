// LiveKit, without its SDK (specs/api/chat-rooms.md#media-server): access tokens and the checks of the webhook's
// token are HS256 JWTs made with node:crypto, and RoomService is called over its Twirp JSON API with fetch. Nothing
// here logs or returns the API secret.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** What `LIVEKIT_*` say, already checked by config.ts. `url` and `publicUrl` are origins. */
export type LiveKitConfig = {
  /** Where the API calls LiveKit, `http(s)://host[:port]`. */
  url: string;
  /** Where the browsers connect, `ws(s)://host[:port]`. */
  publicUrl: string;
  apiKey: string;
  apiSecret: string;
};

/** How long a join token and the admin token of a call are valid. */
export const JOIN_TOKEN_SECONDS = 60;
export const ADMIN_TOKEN_SECONDS = 60;
/** How long one call to LiveKit may take. */
export const LIVEKIT_TIMEOUT_MS = 5_000;
/** The webhook's body is read up to this many bytes. */
export const WEBHOOK_BODY_MAX = 64 * 1024;
/** The webhook's token may be this many seconds past its `exp`, or before its `nbf`, for a clock that drifts. */
const CLOCK_LEEWAY_SECONDS = 10;
/** A response of RoomService is read up to this many characters. */
const RESPONSE_MAX = 2 * 1024 * 1024;

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

/** A JWT signed with HS256. */
export function signJwt(secret: string, claims: Record<string, unknown>): string {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(claims));
  const sig = createHmac('sha256', secret).update(`${head}.${body}`).digest();
  return `${head}.${body}.${b64url(sig)}`;
}

const equalBytes = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The claims of a JWT whose header says exactly HS256 and whose signature matches (compared in constant time),
 * or null. It checks nothing else: `iss`, `exp` and the rest are the caller's. Never throws.
 */
export function verifyJwt(secret: string, token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3 || token.length > 8192) return null;
  const [head, body, sig] = parts as [string, string, string];
  try {
    const header: unknown = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
    // The algorithm is pinned: `none`, `HS384`, an RSA name or a missing field are all refused.
    if (!isRecord(header) || header.alg !== 'HS256') return null;
    const expected = createHmac('sha256', secret).update(`${head}.${body}`).digest();
    if (!equalBytes(expected, Buffer.from(sig, 'base64url'))) return null;
    const claims: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return isRecord(claims) ? claims : null;
  } catch {
    return null;
  }
}

/** The participant attribute that holds the opaque reference of the session a call belongs to. */
export const SESSION_ATTRIBUTE = 's';
/** The participant attribute of a bot: a keyed hash of the token it holds now (renewing the token changes it). */
export const BOT_ATTRIBUTE = 'b';

/** The sources a member may publish: the microphone, the camera, the screen and its sound. */
export const PUBLISH_SOURCES = ['microphone', 'camera', 'screen_share', 'screen_share_audio'] as const;

/** The name of the LiveKit room of one room of the chat. */
export const livekitRoomName = (orgId: string, roomId: string): string =>
  `${orgId.toLowerCase()}.${roomId.toLowerCase()}`;

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ROOM_NAME = new RegExp(`^(${UUID})\\.(${UUID})$`);

/** `<orgId>.<roomId>` taken apart, or null for a LiveKit room that is not one of ours. */
export function parseLivekitRoomName(name: string): { orgId: string; roomId: string } | null {
  const m = ROOM_NAME.exec(name.toLowerCase());
  return m ? { orgId: m[1] as string, roomId: m[2] as string } : null;
}

/** The token a browser connects with: one LiveKit room, this identity, no admin grant. */
export function joinToken(
  cfg: LiveKitConfig,
  who: { identity: string; name: string; sessionRef?: string; botRef?: string; bot?: boolean },
  room: string,
  nowSeconds: number,
): string {
  // A bot only plays its sound: it publishes the microphone and may NOT subscribe (it hears nobody, sees no screen).
  const video = who.bot
    ? {
        roomJoin: true,
        room,
        canSubscribe: false,
        canPublish: true,
        canPublishData: false,
        canPublishSources: ['microphone'],
      }
    : {
        roomJoin: true,
        room,
        canSubscribe: true,
        canPublish: true,
        canPublishData: false,
        canPublishSources: [...PUBLISH_SOURCES],
      };
  return signJwt(cfg.apiSecret, {
    iss: cfg.apiKey,
    sub: who.identity,
    name: who.name,
    iat: nowSeconds,
    nbf: nowSeconds,
    exp: nowSeconds + JOIN_TOKEN_SECONDS,
    // Readable by the other participants: only an opaque keyed hash of the session (`sessionRef`), never its id.
    ...(who.sessionRef ? { attributes: { [SESSION_ATTRIBUTE]: who.sessionRef } } : {}),
    ...(who.botRef ? { attributes: { [BOT_ATTRIBUTE]: who.botRef } } : {}),
    video,
  });
}

/** What one call to RoomService needs: `roomAdmin` on one room, `roomCreate`, or `roomList`. */
export type AdminGrant = 'admin' | 'create' | 'list';

/** The token of one call to RoomService, with the one grant that call needs. */
export function adminToken(
  cfg: LiveKitConfig,
  grant: AdminGrant,
  room: string | null,
  nowSeconds: number,
): string {
  const video =
    grant === 'list'
      ? { roomList: true }
      : grant === 'create'
        ? { roomCreate: true }
        : { roomAdmin: true, room };
  return signJwt(cfg.apiSecret, {
    iss: cfg.apiKey,
    nbf: nowSeconds,
    exp: nowSeconds + ADMIN_TOKEN_SECONDS,
    video,
  });
}

// -- RoomService -----------------------------------------------------------------------------------------

/** LiveKit answered with an error or did not answer. The message never holds a token. */
export class LiveKitError extends Error {
  override name = 'LiveKitError';
  readonly status: number | null;
  /** The Twirp code (`not_found`, ...) when LiveKit gave one. */
  readonly code: string | null;
  constructor(message: string, status: number | null = null, code: string | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
  get notFound(): boolean {
    return this.code === 'not_found' || this.status === 404;
  }
}

export type LiveKitTrack = { sid: string; source: string; type: string; muted: boolean };
export type LiveKitParticipant = {
  sid: string;
  identity: string;
  name: string;
  /** Seconds since the epoch, 0 when unknown. */
  joinedAt: number;
  tracks: LiveKitTrack[];
  attributes: Record<string, string>;
};

const MICROPHONE = new Set(['MICROPHONE', '2']);
const SCREEN = new Set(['SCREEN_SHARE', '3']);
const CAMERA = new Set(['CAMERA', '1']);
/** Protobuf JSON writes an enum as its name, some servers as its number: both are read. */
export const isMicrophone = (source: string): boolean => MICROPHONE.has(source);
/** The picture of a shared screen (its sound alone is not sharing). */
export const isScreen = (source: string): boolean => SCREEN.has(source);
export const isCamera = (source: string): boolean => CAMERA.has(source);

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const pick = (o: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const k of keys) if (o[k] !== undefined) return o[k];
  return undefined;
};

/** A track as LiveKit writes it (camelCase, or snake_case from an older server). */
export function readTrack(raw: unknown): LiveKitTrack | null {
  if (!isRecord(raw)) return null;
  const sid = str(raw.sid);
  if (!sid) return null;
  return {
    sid,
    source: str(raw.source),
    type: str(raw.type),
    muted: raw.muted === true,
  };
}

/** A participant as LiveKit writes it, or null when it has no identity. */
export function readParticipant(raw: unknown): LiveKitParticipant | null {
  if (!isRecord(raw)) return null;
  const identity = str(raw.identity);
  if (!identity) return null;
  const tracks = Array.isArray(raw.tracks) ? raw.tracks : [];
  const joined = Number(str(pick(raw, 'joinedAt', 'joined_at')));
  return {
    sid: str(raw.sid),
    identity,
    name: str(raw.name),
    joinedAt: Number.isFinite(joined) ? joined : 0,
    attributes: isRecord(raw.attributes)
      ? Object.fromEntries(
          Object.entries(raw.attributes).filter(([, v]) => typeof v === 'string') as [string, string][],
        )
      : {},
    tracks: tracks.flatMap((t) => {
      const track = readTrack(t);
      return track ? [track] : [];
    }),
  };
}

export type RoomInfo = { name: string; numParticipants: number };

export type LiveKitDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
};

/** The calls of RoomService the chat needs. One instance per configuration. */
export class LiveKitApi {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;

  private readonly cfg: LiveKitConfig;

  constructor(cfg: LiveKitConfig, deps: LiveKitDeps = {}) {
    this.cfg = cfg;
    this.fetchImpl = deps.fetch ?? fetch;
    this.now = deps.now ?? Date.now;
    this.timeoutMs = deps.timeoutMs ?? LIVEKIT_TIMEOUT_MS;
  }

  private async call(
    method: string,
    grant: AdminGrant,
    room: string | null,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const token = adminToken(this.cfg, grant, room, Math.floor(this.now() / 1000));
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.cfg.url}/twirp/livekit.RoomService/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: 'error',
      });
    } catch (err) {
      // The cause (a URL, a socket error) is not repeated: it could name the token.
      const timeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      throw new LiveKitError(timeout ? `${method} timed out` : `${method} did not reach LiveKit`);
    }
    // An answer cut short is a failure, never an empty list: "nobody is there" would let someone removed stay.
    const text = await res.text().catch(() => null);
    if (text === null) throw new LiveKitError(`${method} answer cut short`, res.ok ? null : res.status);
    if (text.length > RESPONSE_MAX) throw new LiveKitError(`${method} answer too large`, res.status);
    let json: unknown = {};
    if (text.trim() !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        if (res.ok) throw new LiveKitError(`${method} answered something that is not JSON`, res.status);
      }
    }
    if (!res.ok) {
      const code = isRecord(json) && typeof json.code === 'string' ? json.code : null;
      throw new LiveKitError(`${method} refused with ${res.status}`, res.status, code);
    }
    return json;
  }

  /** The LiveKit rooms that exist now. */
  async listRooms(): Promise<RoomInfo[]> {
    const out = await this.call('ListRooms', 'list', null, {});
    const rooms = isRecord(out) && Array.isArray(out.rooms) ? out.rooms : [];
    return rooms.flatMap((r) => {
      if (!isRecord(r) || !str(r.name)) return [];
      const n = Number(str(pick(r, 'numParticipants', 'num_participants')));
      return [{ name: str(r.name), numParticipants: Number.isFinite(n) ? n : 0 }];
    });
  }

  /** Who is in the room; none for a room LiveKit does not hold. */
  async listParticipants(room: string): Promise<LiveKitParticipant[]> {
    try {
      const out = await this.call('ListParticipants', 'admin', room, { room });
      const list = isRecord(out) && Array.isArray(out.participants) ? out.participants : [];
      return list.flatMap((p) => {
        const participant = readParticipant(p);
        return participant ? [participant] : [];
      });
    } catch (err) {
      if (err instanceof LiveKitError && err.notFound) return [];
      throw err;
    }
  }

  /** Disconnects someone; true when they were there. */
  async removeParticipant(room: string, identity: string): Promise<boolean> {
    try {
      await this.call('RemoveParticipant', 'admin', room, { room, identity });
      return true;
    } catch (err) {
      if (err instanceof LiveKitError && err.notFound) return false;
      throw err;
    }
  }

  /** Mutes one published track of someone; false when the room, the person or the track is not there. */
  async mutePublishedTrack(room: string, identity: string, trackSid: string): Promise<boolean> {
    try {
      await this.call('MutePublishedTrack', 'admin', room, {
        room,
        identity,
        track_sid: trackSid,
        muted: true,
      });
      return true;
    } catch (err) {
      if (err instanceof LiveKitError && err.notFound) return false;
      throw err;
    }
  }

  /** Closes the room and disconnects everyone in it. */
  async deleteRoom(room: string): Promise<void> {
    try {
      await this.call('DeleteRoom', 'create', room, { room });
    } catch (err) {
      if (!(err instanceof LiveKitError && err.notFound)) throw err;
    }
  }

  /**
   * Makes the room with its most people (`CreateRoom` leaves a room that exists as it is): LiveKit itself then
   * refuses a join past the limit. `emptyTimeout` is in seconds.
   */
  async createRoom(room: string, maxParticipants: number, emptyTimeout = 300): Promise<void> {
    await this.call('CreateRoom', 'create', room, {
      name: room,
      max_participants: maxParticipants,
      empty_timeout: emptyTimeout,
    });
  }
}

// -- Webhook ---------------------------------------------------------------------------------------------

/** One event of a LiveKit webhook, as far as the chat reads it. */
export type WebhookEvent = {
  event: string;
  /** The LiveKit room name. */
  room: string;
  participant: LiveKitParticipant | null;
  track: LiveKitTrack | null;
  /** Seconds since the epoch, 0 when absent. */
  createdAt: number;
};

/**
 * Checks the `Authorization` token of a webhook against the raw body and reads the event. The token is HS256 with
 * the API secret, its `iss` is the API key, it is not expired, and its `sha256` is the hash of the body bytes.
 * Everything is compared in constant time. Null is a refusal (401): nothing says which check failed.
 */
export function readWebhook(
  cfg: LiveKitConfig,
  authorization: string | undefined,
  rawBody: Uint8Array,
  nowSeconds: number,
): WebhookEvent | null {
  if (!authorization || rawBody.byteLength > WEBHOOK_BODY_MAX) return null;
  const token = authorization.replace(/^Bearer\s+/i, '').trim();
  const claims = verifyJwt(cfg.apiSecret, token);
  if (!claims) return null;
  const iss = Buffer.from(typeof claims.iss === 'string' ? claims.iss : '');
  if (!equalBytes(iss, Buffer.from(cfg.apiKey))) return null;
  const exp = claims.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp) || nowSeconds > exp + CLOCK_LEEWAY_SECONDS)
    return null;
  const nbf = claims.nbf;
  if (nbf !== undefined && (typeof nbf !== 'number' || nowSeconds < nbf - CLOCK_LEEWAY_SECONDS)) return null;
  const claimed = typeof claims.sha256 === 'string' ? claims.sha256 : '';
  const actual = createHash('sha256').update(rawBody).digest();
  // LiveKit writes the digest in base64; the url-safe alphabet and a missing padding are read the same.
  if (!claimed || !equalBytes(Buffer.from(claimed, 'base64'), actual)) return null;
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(rawBody).toString('utf8'));
  } catch {
    return null;
  }
  if (!isRecord(json) || typeof json.event !== 'string') return null;
  const room = isRecord(json.room) ? str(json.room.name) : '';
  const created = Number(str(pick(json, 'createdAt', 'created_at')));
  return {
    event: json.event,
    room,
    participant: readParticipant(json.participant),
    track: readTrack(json.track),
    createdAt: Number.isFinite(created) ? created : 0,
  };
}
