import { createHash, timingSafeEqual } from 'node:crypto';

/** Sent by packages/push next to the VAPID Authorization, to the relay's endpoints only. */
export const INSTANCE_TOKEN_HEADER = 'x-relay-token';

export const hashInstanceToken = (token: string): Buffer => createHash('sha256').update(token).digest();

/**
 * The Plimail instances allowed to push through the relay: without one of their tokens nobody can, so the
 * relay is not an open door to the app's APNs and FCM credentials. The relay keeps only SHA-256 hashes.
 */
export class InstanceAuth {
  private readonly entries: { name: string; hash: Buffer }[];

  constructor(entries: { name: string; hash: Buffer }[]) {
    this.entries = entries;
  }

  /**
   * `RELAY_INSTANCES`: `name:sha256hex` pairs separated by commas or newlines, the hex being
   * `printf %s "$TOKEN" | sha256sum`. A malformed or duplicate entry is an error, not a skipped line.
   */
  static parse(spec: string): InstanceAuth {
    const entries: { name: string; hash: Buffer }[] = [];
    for (const part of spec.split(/[,\n]/)) {
      const item = part.trim();
      if (!item) continue;
      const m = /^([A-Za-z0-9_.-]{1,64}):([0-9a-fA-F]{64})$/.exec(item);
      if (!m) throw new Error(`RELAY_INSTANCES: "${item.slice(0, 20)}…" is not name:sha256hex`);
      const [, name = '', hex = ''] = m;
      if (entries.some((e) => e.name === name)) throw new Error(`RELAY_INSTANCES: ${name} appears twice`);
      entries.push({ name, hash: Buffer.from(hex, 'hex') });
    }
    if (entries.length === 0) throw new Error('RELAY_INSTANCES lists no instance');
    return new InstanceAuth(entries);
  }

  get size(): number {
    return this.entries.length;
  }

  /** The instance's name, or null. Compares every entry in constant time, whichever matches. */
  check(token: string | undefined): string | null {
    if (!token || token.length < 32 || token.length > 512) return null;
    const given = hashInstanceToken(token);
    let found: string | null = null;
    for (const e of this.entries) if (timingSafeEqual(given, e.hash) && !found) found = e.name;
    return found;
  }
}
