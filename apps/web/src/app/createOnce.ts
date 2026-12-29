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
/**
 * It was deleted where it was, to be made anew where it is wanted, and that is not done, or not known to be (`unsure`).
 * `cause`: how the last try ended. Asked again, it is created.
 */
export class CreateRemovedError extends Error {
  override name = 'CreateRemovedError';
  readonly unsure: boolean;
  constructor(unsure: boolean, cause: unknown) {
    super('deleted, not created again', { cause });
    this.unsure = unsure;
  }
}
/** An earlier try had no answer, and the server takes no key any more to say what became of it. Asked again, it is made. */
export class CannotTellError extends Error {
  override name = 'CannotTellError';
}
/** The form was closed between two tries: nothing more is sent, and there is nobody to tell. */
export class CreateStoppedError extends Error {
  override name = 'CreateStoppedError';
}

/** The headers of a creation: its key, or nothing for a server that takes none. */
export const keyHeaders = (key: string | undefined) => (key ? { headers: { [CREATE_KEY_HEADER]: key } } : {});

/**
 * What an earlier try made: its id, a request of the same kind as it, and every request that was left without an answer:
 * one of them made it, and it may hold any of them.
 */
export type Earlier<C> = Made<C> & { tried: readonly C[] };
type Made<C> = { id: string; like: C };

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
export function leavesDoubt(err: unknown): boolean {
  if (err instanceof NetworkError) return !err.neverSent;
  if (err instanceof ResponseMismatchError) return true;
  if (!(err instanceof ApiError)) return false;
  if (err.status === 409) return err.code === 'busy';
  // A 503 with a code is a function switched off, said before anything is written.
  if (err.status === 503 && err.code !== undefined) return err.code === 'server_busy';
  return err.status === 408 || err.status >= 500;
}

const neverSent = (err: unknown) => err instanceof NetworkError && err.neverSent;

const takesKeys = async () => (await api.call(route('auth.me'), {})).user.createKeys === true;
/** The `code` of a 409. */
const refusal = (err: unknown) => (err instanceof ApiError && err.status === 409 ? err.code : undefined);

export class CreateOnce<C, T> {
  readonly #io: Io<C, T>;
  #key = uuid();
  /** What was sent without an answer, to create it or to change it. */
  #tried: C[] = [];
  /** What an earlier try made, once the server named it. */
  #made: Made<C> | null = null;
  /** The thing was asked to be deleted, to be made anew elsewhere, and that had no answer. */
  #removing = false;
  /** It was deleted so, and is not known to be made anew. */
  #removed = false;
  /** A try had no answer, and nothing can tell what became of it: it had no key, or the server takes none any more. */
  #untold = false;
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

  /**
   * The thing is there, or may be, in whole or in part. False: nothing that was sent can have made it, whatever the last
   * failure is (the question before the first try, or a browser offline).
   */
  get mayBeThere() {
    return this.#untold || this.#begun;
  }

  /** An earlier try with the key made it, or may have. */
  get #begun() {
    return this.#made !== null || this.#tried.length > 0;
  }

  async save(content: C): Promise<T> {
    try {
      const done = await this.#save(content);
      this.#removed = false;
      return done;
    } catch (err) {
      throw this.#removed ? new CreateRemovedError(this.mayBeThere, err) : err;
    }
  }

  async #save(content: C): Promise<T> {
    let failure: unknown;
    for (const pause of [0, ...createPauses.ms]) {
      if (pause) await new Promise((done) => setTimeout(done, pause));
      if (this.#stopped) throw new CreateStoppedError();
      let keyed = true;
      try {
        // What is there already is changed by its id: no key is needed.
        if (!this.#made) keyed = await takesKeys();
      } catch (err) {
        if (!(this.#begun || this.#removed) || !(leavesDoubt(err) || neverSent(err))) throw err;
        failure = err;
        continue;
      }
      if (this.#stopped) throw new CreateStoppedError();
      if (!keyed) {
        // Never a second try on such a server without the person asking: it would make two.
        if (this.#tried.length) throw this.#cannotTell();
        try {
          return await this.#io.create(content, undefined);
        } catch (err) {
          if (leavesDoubt(err)) this.#untold = true;
          throw err;
        }
      }
      try {
        return await (this.#made ? this.#finish(this.#made, content) : this.#send(content));
      } catch (err) {
        // Offline, this try changes nothing to the doubt an earlier one left, nor to what was deleted.
        if (!leavesDoubt(err) && !(neverSent(err) && (this.#begun || this.#removed))) throw err;
        failure = err;
      }
    }
    throw new NoAnswerError('no answer to a creation', { cause: failure });
  }

  async #send(content: C): Promise<T> {
    try {
      return await this.#io.create(content, this.#key);
    } catch (err) {
      if (leavesDoubt(err)) this.#tried.push(content);
      const code = refusal(err);
      if (code === 'create_gone') {
        this.#renew();
        this.#removed = false;
        throw new CreateGoneError('created, then deleted');
      }
      if (code !== 'create_changed') throw err;
      this.#made = this.#named(err, content) ?? (await this.#otherKind());
    }
    if (this.#made) {
      this.#removed = false;
      return this.#finish(this.#made, content);
    }
    this.#renew();
    return this.#send(content);
  }

  /**
   * Brings what an earlier try made to `content`, by its id. Never by the creation again: an update whose answer was lost
   * may have changed the item, and the server would still say « created » to the content it was made with.
   */
  async #finish(made: Made<C>, content: C, again = false): Promise<T> {
    const earlier = { ...made, tried: this.#tried };
    let deleting = this.#removing;
    try {
      const done = await this.#io.update(earlier, content).catch((err) => {
        // It may hold this too from now on.
        if (leavesDoubt(err)) this.#tried.push(content);
        throw err;
      });
      if (done !== 'elsewhere') {
        this.#removing = false;
        return done;
      }
      deleting = true;
      await this.#io.remove(earlier).catch((err) => {
        if (leavesDoubt(err)) this.#removing = true;
        throw err;
      });
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404) || again) throw err;
      // Another id after a sync, or deleted: the server knows by the key.
      const id = await this.#idNow(made);
      if (id !== null) {
        this.#made = { ...made, id };
        return this.#finish(this.#made, content, true);
      }
      if (!deleting) {
        this.#renew();
        throw new CreateGoneError('created, then deleted');
      }
    }
    // Kept until it is made anew: the next tries, and the next saves, create it.
    this.#renew();
    this.#removed = true;
    return this.#send(content);
  }

  /** Asked again, it is a first try. */
  #cannotTell(): CannotTellError {
    this.#renew();
    this.#removed = false;
    this.#untold = true;
    return new CannotTellError('no key to ask about an earlier try');
  }

  /** The id of what the key made; null when it is deleted. Its answer says nothing of what the item holds now. */
  async #idNow({ like }: Made<C>): Promise<string | null> {
    // Without a key it would be one more.
    if (!(await takesKeys())) throw this.#cannotTell();
    try {
      return this.#io.idOf(await this.#io.create(like, this.#key));
    } catch (err) {
      const code = refusal(err);
      if (code === 'create_gone') return null;
      const made = code === 'create_changed' ? this.#named(err, like) : null;
      if (!made) throw err;
      return made.id;
    }
  }

  /**
   * The key made a thing of another kind (a contact of the app, now wanted in an address book) and the server does not
   * say which: the earlier try sent again says it.
   */
  async #otherKind(): Promise<Made<C> | null> {
    for (const like of [...this.#tried].reverse()) {
      try {
        const id = this.#io.idOf(await this.#io.create(like, this.#key));
        return { id, like };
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
  #named(err: unknown, like: C): Made<C> | null {
    const id = err instanceof ApiError ? (err.body as { id?: unknown } | null)?.id : undefined;
    return typeof id === 'string' ? { id, like } : null;
  }

  /** The key did its work: what comes next is another thing. */
  #renew() {
    this.#key = uuid();
    this.#tried = [];
    this.#made = null;
    this.#removing = false;
  }
}
