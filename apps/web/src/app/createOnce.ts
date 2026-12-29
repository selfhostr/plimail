// One thing to create (an event, a contact), however many times it is asked: every try carries the same
// `X-Idempotency-Key` (specs/api/calendar.md#create-keys), so that a lost answer never makes a second one, nor invites
// its guests twice. One `CreateOnce` per form: its key ends with it.
//
// An older server ignores the key without a word. It is asked whether it takes one (`createKeys` of `auth.me`, never a
// kept answer) at each « save », and again just before each try this module makes by itself.
import { ApiError, NetworkError, ResponseMismatchError, route } from '@plimail/client';
import { CREATE_KEY_HEADER } from '@plimail/contract';
import { api } from './api.ts';
import { uuid } from './uuid.ts';

/** The waits before the tries that follow the first one, in ms; the tests shorten them. */
export const createPauses = { ms: [2_000, 5_000] };

/** No try had an answer: the thing may be there. Asked again, it goes with the same key. */
export class NoAnswerError extends Error {
  override name = 'NoAnswerError';
}
/** An earlier try made it, and it was deleted since. Asked again, it is made anew. */
export class CreateGoneError extends Error {
  override name = 'CreateGoneError';
}
/** The form was closed between two tries: nothing more is sent, and there is nobody to tell. */
export class CreateStoppedError extends Error {
  override name = 'CreateStoppedError';
}

/** The headers of a creation: its key, or nothing for a server that takes none. */
export const keyHeaders = (key: string | undefined) => (key ? { headers: { [CREATE_KEY_HEADER]: key } } : {});

/**
 * What an earlier try made: its id, a request of the same kind as it, and every request that was left without an answer,
 * one of which made it.
 */
export type Earlier<C> = { id: string; like: C; tried: readonly C[] };

type Io<C, T> = {
  create: (content: C, key: string | undefined) => Promise<T>;
  idOf: (made: T) => string;
  /**
   * Brings the thing an earlier try made to what is wanted now. `elsewhere`: it cannot be moved to where it is wanted,
   * and is to be deleted and made anew there.
   */
  update: (made: Earlier<C>, wanted: C) => Promise<T | 'elsewhere'>;
  remove: (made: Earlier<C>) => Promise<unknown>;
};

/** After this failure the server may have done what was asked, or be doing it: the same request can be sent again. */
function leavesDoubt(err: unknown): boolean {
  if (err instanceof NetworkError || err instanceof ResponseMismatchError) return true;
  if (!(err instanceof ApiError)) return false;
  if (err.status === 409) return err.code === 'busy';
  // A 503 with a code is a function switched off, said before anything is written.
  if (err.status === 503 && err.code !== undefined) return err.code === 'server_busy';
  return err.status === 408 || err.status >= 500;
}

const takesKeys = async () => (await api.call(route('auth.me'), {})).user.createKeys === true;
/** The `code` of a 409. */
const refusal = (err: unknown) => (err instanceof ApiError && err.status === 409 ? err.code : undefined);

export class CreateOnce<C, T> {
  readonly #io: Io<C, T>;
  #key = uuid();
  /** What was sent under the key without an answer. */
  #tried: C[] = [];
  /** The thing was asked to be deleted, to be made anew elsewhere. */
  #replacing = false;
  #stopped = false;

  constructor(io: Io<C, T>) {
    this.#io = io;
  }

  /** The form is closed: a try under way ends, no other follows. */
  stop() {
    this.#stopped = true;
  }

  /** The form is there (again: React mounts a component twice in development). */
  resume() {
    this.#stopped = false;
  }

  async save(content: C): Promise<T> {
    let failure: unknown;
    for (const pause of [0, ...createPauses.ms]) {
      if (pause) await new Promise((done) => setTimeout(done, pause));
      let keyed: boolean;
      try {
        keyed = await takesKeys();
      } catch (err) {
        if (!this.#tried.length || !leavesDoubt(err)) throw err;
        failure = err;
        continue;
      }
      if (this.#stopped) throw new CreateStoppedError();
      if (!keyed) {
        // Never a second try by itself on such a server.
        if (failure) throw failure;
        return this.#io.create(content, undefined);
      }
      try {
        return await this.#send(content);
      } catch (err) {
        if (!leavesDoubt(err)) throw err;
        failure = err;
      }
    }
    throw new NoAnswerError('no answer to a creation', { cause: failure });
  }

  async #send(content: C, again = false): Promise<T> {
    let made: Earlier<C> | null;
    try {
      return await this.#io.create(content, this.#key);
    } catch (err) {
      if (leavesDoubt(err)) this.#tried.push(content);
      const code = refusal(err);
      if (code === 'create_gone') {
        const wanted = this.#replacing;
        this.#renew();
        if (wanted) return this.#send(content);
        throw new CreateGoneError('created, then deleted');
      }
      if (code !== 'create_changed') throw err;
      made = this.#named(err, content) ?? (await this.#otherKind());
    }
    if (made) {
      try {
        const done = await this.#io.update(made, content);
        if (done !== 'elsewhere') return done;
        this.#replacing = true;
        await this.#io.remove(made);
      } catch (err) {
        // The server knows best what became of it (another id after a sync, or deleted).
        if (err instanceof ApiError && err.status === 404 && !again) return this.#send(content, true);
        throw err;
      }
    }
    this.#renew();
    return this.#send(content);
  }

  /**
   * The key made a thing of another kind (a contact of the app, now wanted in an address book) and the server does not
   * say which: the earlier try sent again says it.
   */
  async #otherKind(): Promise<Earlier<C> | null> {
    for (const like of [...this.#tried].reverse()) {
      try {
        const id = this.#io.idOf(await this.#io.create(like, this.#key));
        return { id, like, tried: this.#tried };
      } catch (err) {
        const code = refusal(err);
        if (code === 'create_gone') return null;
        if (code !== 'create_changed') throw err;
        const made = this.#named(err, like);
        if (made) return made;
      }
    }
    return null;
  }

  /** The thing a `create_changed` names, in answer to `like`. */
  #named(err: unknown, like: C): Earlier<C> | null {
    const id = err instanceof ApiError ? (err.body as { id?: unknown } | null)?.id : undefined;
    return typeof id === 'string' ? { id, like, tried: this.#tried } : null;
  }

  /** The key did its work: what comes next is another thing. */
  #renew() {
    this.#key = uuid();
    this.#tried = [];
    this.#replacing = false;
  }
}
