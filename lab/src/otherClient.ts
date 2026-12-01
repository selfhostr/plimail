import type { ImapFlow } from 'imapflow';
import { type ConnectOptions, connect } from './imap.ts';

/**
 * A second IMAP session acting on the same mailbox as the engine under test: another mail client.
 * Everything here goes by UID, the way a real client would.
 */
export class OtherClient {
  private readonly client: ImapFlow;

  private constructor(client: ImapFlow) {
    this.client = client;
  }

  static async open(options: ConnectOptions = {}): Promise<OtherClient> {
    return new OtherClient(await connect(options));
  }

  /** APPEND a message; resolves to its UID. */
  async add(path: string, raw: string | Buffer, flags: string[] = []): Promise<number> {
    const res = await this.client.append(path, raw, flags);
    const uid = res ? res.uid : undefined;
    if (!uid) throw new Error('APPEND returned no UID');
    return uid;
  }

  async flag(path: string, uid: number, add: string[] = [], remove: string[] = []): Promise<void> {
    await this.inFolder(path, async () => {
      if (add.length) await this.client.messageFlagsAdd({ uid: String(uid) }, add, { uid: true });
      if (remove.length) await this.client.messageFlagsRemove({ uid: String(uid) }, remove, { uid: true });
    });
  }

  /** MOVE; resolves to the UID in the destination. */
  async move(path: string, uid: number, destination: string): Promise<number | undefined> {
    return this.inFolder(path, async () => {
      const res = await this.client.messageMove(String(uid), destination, { uid: true });
      return res ? res.uidMap?.get(uid) : undefined;
    });
  }

  /** Mark \Deleted and EXPUNGE: permanent. */
  async expunge(path: string, uid: number): Promise<void> {
    await this.inFolder(path, async () => {
      await this.client.messageDelete(String(uid), { uid: true });
    });
  }

  async close(): Promise<void> {
    await this.client.logout().catch(() => {});
  }

  private async inFolder<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const lock = await this.client.getMailboxLock(path);
    try {
      return await fn();
    } finally {
      lock.release();
    }
  }
}
