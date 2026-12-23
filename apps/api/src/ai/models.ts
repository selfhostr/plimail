// The models an admin may pick from, where the service publishes them with a price: OpenRouter, whose list is public
// (no key goes with the request). Fetched through ai/http.ts like every provider call, at a fixed address, kept a
// few hours for the whole instance. The list is a help: a name typed by hand is saved whether or not it is in it.
import type { AiModel, AiModelKind } from '@plimail/contract';
import { failureOfHttp, failureOfStatus, unusableAnswer } from './errors.ts';
import type { AiHttp } from './http.ts';
import { readAll } from './providers.ts';

const URLS: Record<AiModelKind, string> = {
  chat: 'https://openrouter.ai/api/v1/models',
  transcription: 'https://openrouter.ai/api/v1/models?output_modalities=transcription',
};
const KEPT_MS = 6 * 60 * 60 * 1000;
/** After a failure, how long before the service is asked again. */
const RETRY_MS = 60_000;
const TIMEOUT_MS = 10_000;
const MAX_MODELS = 1000;
/**
 * Prices are per second of audio, but nothing in the list says so, and a few models put another unit there (0.36 for
 * an hour). Above this per hour it is not a price per second: none is shown.
 */
const MAX_PER_HOUR = 20;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const price = (v: unknown): number | null => {
  const n = typeof v === 'string' || typeof v === 'number' ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** No float dust: 0.0000583333 a second is 0.21 an hour. */
const rounded = (n: number) => Number(n.toPrecision(4));

/** One entry of OpenRouter's list, or null when this app cannot use it. */
export function modelOf(kind: AiModelKind, raw: unknown): AiModel | null {
  const m = obj(raw);
  if (typeof m.id !== 'string' || !m.id || m.id.length > 200) return null;
  const pricing = obj(m.pricing);
  const [prompt, completion] = [price(pricing.prompt), price(pricing.completion)];
  const base = {
    id: m.id,
    name: typeof m.name === 'string' && m.name ? m.name.slice(0, 200) : m.id,
    pricePerHour: null,
    priceIn: null,
    priceOut: null,
  };
  if (kind === 'transcription') {
    // The batch variants answer hours later: a note waits for its text.
    if (m.id.endsWith(':batch')) return null;
    // A price on what is written means tokens, not seconds.
    const hour = completion ? null : prompt === null ? null : rounded(prompt * 3600);
    return { ...base, pricePerHour: hour !== null && hour <= MAX_PER_HOUR ? hour : null };
  }
  // The assistant looks things up with tools: a model without them cannot serve it.
  if (!Array.isArray(m.supported_parameters) || !m.supported_parameters.includes('tools')) return null;
  return {
    ...base,
    priceIn: prompt === null ? null : rounded(prompt * 1e6),
    priceOut: completion === null ? null : rounded(completion * 1e6),
  };
}

const cheapestFirst = (a: AiModel, b: AiModel) =>
  (a.pricePerHour ?? Number.POSITIVE_INFINITY) - (b.pricePerHour ?? Number.POSITIVE_INFINITY) ||
  a.id.localeCompare(b.id);

export class ModelCatalog {
  private readonly kept = new Map<AiModelKind, { until: number; models: Promise<AiModel[]> }>();
  private readonly http: AiHttp;
  private readonly now: () => number;

  constructor(http: AiHttp, now: () => number) {
    this.http = http;
    this.now = now;
  }

  /** The list, from memory when it is recent. Requests at the same time share one fetch. Throws an AiFailure. */
  list(kind: AiModelKind): Promise<AiModel[]> {
    const found = this.kept.get(kind);
    if (found && found.until > this.now()) return found.models;
    const entry = { until: this.now() + KEPT_MS, models: this.fetch(kind) };
    this.kept.set(kind, entry);
    entry.models.catch(() => {
      entry.until = this.now() + RETRY_MS;
    });
    return entry.models;
  }

  private async fetch(kind: AiModelKind): Promise<AiModel[]> {
    let raw: string;
    try {
      const res = await this.http({
        method: 'GET',
        url: URLS[kind],
        headers: { accept: 'application/json' },
        trusted: false,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status !== 200) {
        res.cancel();
        throw failureOfStatus(res.status, res.headers);
      }
      raw = await readAll(res);
    } catch (err) {
      throw failureOfHttp(err);
    }
    let data: unknown;
    try {
      data = obj(JSON.parse(raw)).data;
    } catch {
      throw unusableAnswer();
    }
    if (!Array.isArray(data)) throw unusableAnswer();
    const models = data
      .slice(0, MAX_MODELS)
      .map((m) => modelOf(kind, m))
      .filter((m) => m !== null);
    return models.sort(kind === 'transcription' ? cheapestFirst : (a, b) => a.id.localeCompare(b.id));
  }
}
