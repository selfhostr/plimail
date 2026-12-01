import type { ContractEnv } from '../env.ts';
import type { HttpClient, QueryValue, RawBody } from '../http.ts';

/** What a fixture can use: the signed-in client, the lab account and values shared between cases. */
export type Ctx = {
  env: ContractEnv;
  /** Signed in as the admin of the backend under test. */
  http: HttpClient;
  /** A new client with no cookie. */
  anonymous(): HttpClient;
  /** A new client signed in as the admin: a second session, for cases that would spoil `http`. */
  signIn(): Promise<HttpClient>;
  admin: { id: string | number; username: string; password: string };
  /** The lab mail account added at bootstrap. */
  account: { id: string; email: string };
  /** A unique tag of this run, in the subject of every seeded message. */
  runId: string;
  /** Values one case leaves for a later one, e.g. the id of something it created. */
  store: Map<string, unknown>;
};

export type Resolvable<T> = T | ((ctx: Ctx) => T | Promise<T>);

/**
 * Order of the run: every `read` case, then `write`, then `destroy`, then `last`
 * (e.g. logout). The default comes from the method: GET is `read`, DELETE is `destroy`, others `write`.
 */
export type Phase = 'read' | 'write' | 'destroy' | 'last';

/** One real call of a route. */
export type FixtureCase = {
  /** Shown next to the route id when a route has several cases. */
  name?: string;
  params?: Resolvable<Record<string, string | number>>;
  query?: Resolvable<Record<string, QueryValue>>;
  /** JSON body. */
  body?: Resolvable<object | string | number | boolean | null>;
  /** Multipart body instead of JSON (uploads). */
  form?: Resolvable<FormData>;
  /** Extra request headers (lowercase names), e.g. `depth` or `if-match` for the CardDAV routes. */
  headers?: Resolvable<Record<string, string>>;
  /** Raw body with its content type (uploads the frontend sends as a bare file). */
  raw?: Resolvable<RawBody>;
  /** Exact status expected. Without it, any status below 400 passes (if the contract documents it). */
  expectStatus?: number;
  /** Send without the session cookie. */
  anonymous?: boolean;
  /** Send with another client, e.g. a second session from `ctx.signIn()` kept in `ctx.store`. */
  client?: (ctx: Ctx) => HttpClient | Promise<HttpClient>;
  /**
   * The request deliberately breaks the route's params/query/body schema (to reach a 400).
   * Otherwise the harness checks the request against the contract first: a fixture the contract
   * would refuse is a broken fixture, or a contract that is too strict for what the frontend sends.
   */
  invalidInput?: boolean;
  phase?: Phase;
  before?: (ctx: Ctx) => Promise<void>;
  /** Runs after a validated response, e.g. to remember an id or to sign in again. */
  after?: (ctx: Ctx, body: unknown) => Promise<void> | void;
  /** Do not call this route, and say why (e.g. it would talk to the outside world). */
  skip?: string;
  /**
   * Skip only against the old backend (`CONTRACT_TARGET=legacy`, the default), and say why: the
   * contract has the new backend's answer on purpose (a V1.1-empty route the old one implements).
   */
  legacySkip?: string;
  /**
   * Skip only against the new backend (`CONTRACT_TARGET=new`), and say why: the old backend's answer
   * differs on purpose, and a sibling case with `legacySkip` holds the V1 expectation.
   */
  newSkip?: string;
};

/** The cases of one domain, by route id. */
export type DomainFixtures = Record<string, FixtureCase | readonly FixtureCase[]>;

/** Types a fixture file, so `(ctx) => ...` values get their `ctx` type. */
export function defineFixtures(fixtures: DomainFixtures): DomainFixtures {
  return fixtures;
}
