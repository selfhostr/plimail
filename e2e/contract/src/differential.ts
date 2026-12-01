/**
 * The contract differential: each case of the contract run sent to the old and to the new backend,
 * both answers normalized like the HAR journey, then compared by @plimail/e2e-diff with its allowlist.
 */
import {
  applyAliases,
  type Difference,
  diffFrames,
  diffPair,
  type Entry,
  explain,
  type Frame,
  markdownReport,
  type Rule,
} from '@plimail/e2e-diff';
import { normalizeHar } from '@plimail/e2e-har/normalize';
import type { SentRequest } from './execute.ts';
import { buildQuery, type HttpResponse } from './http.ts';
import type { CapturedFrame } from './ws.ts';

/**
 * V1.1-empty routes the old backend would serve by reaching the internet (key servers, favicons,
 * OAuth and AI providers, its diagnostics endpoint). The differential sends them to the new backend
 * only and lists them as not compared.
 */
export const LEGACY_OUTBOUND: ReadonlySet<string> = new Set([
  'pgp.lookup',
  'senderFavicons.get',
  'categories.addSource',
  'categories.refreshSource',
  'categories.aiClassify',
  'categories.recategorize',
  'integrations.save',
  'oauth.microsoftCallback',
  'oauth.googleCallback',
  'oauth.microsoftDeviceStart',
  'oauth.microsoftDevicePoll',
  'oidc.start',
  'oidc.callback',
  'ai.adminTest',
  'ai.adminOpenrouterModels',
  'ai.codexStart',
  'ai.codexPoll',
  'ai.chat',
  'ai.translateMessage',
  'ai.scamCheck',
  'ai.writingStyleLearn',
  'diagnostics.report',
]);

/** One side of a case: the answer, or why the harness got none. */
export type SideCall =
  | { request: SentRequest; response: HttpResponse }
  | { request?: SentRequest; error: string };

function bodyText(body: unknown): { text?: string; mimeType: string } {
  if (body === undefined) return { mimeType: '' };
  if (body instanceof Uint8Array)
    return { text: `<${body.length > 0 ? 'bytes' : 'empty'}>`, mimeType: 'text/plain' };
  if (typeof body === 'string') return { text: body, mimeType: 'text/plain' };
  return { text: JSON.stringify(body), mimeType: 'application/json' };
}

/** A call as a normalized HAR entry, through the journey's normalizer (same placeholders, same secrets). */
export function toEntry(baseUrl: string, method: string, call: SideCall, secrets: string[]): Entry {
  const path = call.request?.path ?? '/';
  const req = bodyText(call.request?.body);
  const res = 'response' in call ? bodyText(call.response.body) : bodyText({ harnessError: call.error });
  const raw = {
    log: {
      entries: [
        {
          request: {
            method,
            url: `${baseUrl}${path}${buildQuery(call.request?.query)}`,
            ...(req.text !== undefined ? { postData: { mimeType: req.mimeType, text: req.text } } : {}),
          },
          response: {
            status: 'response' in call ? call.response.status : 0,
            content: {
              mimeType: 'response' in call ? call.response.contentType : res.mimeType,
              ...(res.text !== undefined ? { text: res.text } : {}),
            },
          },
        },
      ],
    },
  };
  const normalized = normalizeHar(raw, { origin: baseUrl, secrets }) as { log: { entries: Entry[] } };
  const entry = normalized.log.entries[0];
  if (!entry) throw new Error('normalizer dropped the entry');
  return entry;
}

/** Received WebSocket frames as normalized frames. */
export function toFrames(frames: readonly CapturedFrame[], baseUrl: string, secrets: string[]): Frame[] {
  const raw = {
    log: {
      entries: [
        {
          request: { method: 'GET', url: `${baseUrl.replace(/^http/, 'ws')}/ws` },
          response: { status: 101 },
          _webSocketMessages: frames.map((f) => ({ type: 'receive', opcode: 1, data: f.raw })),
        },
      ],
    },
  };
  const normalized = normalizeHar(raw, { origin: baseUrl, secrets }) as { log: { entries: Entry[] } };
  return normalized.log.entries[0]?.frames ?? [];
}

export type DiffCase = {
  domain: string;
  routeId: string;
  title: string;
  /** `GET /api/accounts`: the contract path, so HAR and contract rules share route keys. */
  key: string;
  legacy?: Entry;
  new?: Entry;
  /** Why only one side was called. */
  note?: string;
};

export type Side = { aliases: [RegExp | string, string][] };

/** Collects the cases of a run, compares each, and writes the report at the end. */
export class DiffRecorder {
  readonly rules: readonly Rule[];
  readonly #legacy: Side;
  readonly #new: Side;
  readonly cases: (DiffCase & { differences: Difference[] })[] = [];
  #frames: Difference[] = [];

  constructor(rules: readonly Rule[], legacy: Side, neu: Side) {
    this.rules = rules;
    this.#legacy = legacy;
    this.#new = neu;
  }

  /** Compares one case; returns its unexplained differences. */
  add(c: DiffCase): Difference[] {
    let differences: Difference[] = [];
    if (c.legacy && c.new) {
      const a = applyAliases(c.legacy, this.#legacy.aliases);
      const b = applyAliases(c.new, this.#new.aliases);
      const found = diffPair({ source: 'contract', key: c.key, routeId: c.routeId, case: c.title }, a, b);
      differences = explain(found, this.rules).differences;
    }
    this.cases.push({ ...c, differences });
    return differences.filter((d) => !d.explainedBy);
  }

  /** Compares the WebSocket frames each side received during the run; returns the unexplained ones. */
  frames(legacy: readonly Frame[], neu: readonly Frame[]): Difference[] {
    const a = legacy.map((f) => ({ dir: f.dir, data: applyFrame(f, this.#legacy.aliases) }));
    const b = neu.map((f) => ({ dir: f.dir, data: applyFrame(f, this.#new.aliases) }));
    this.#frames = explain(diffFrames(a, b, 'ws'), this.rules).differences;
    return this.#frames.filter((d) => !d.explainedBy);
  }

  get differences(): Difference[] {
    return [...this.cases.flatMap((c) => c.differences), ...this.#frames];
  }

  report(labels: { legacy: string; new: string }): { markdown: string; unexplained: number } {
    const all = this.differences;
    const ex = explain(all, this.rules);
    const compared = this.cases.filter((c) => c.legacy && c.new);
    const oneSide = this.cases.filter((c) => !(c.legacy && c.new));
    const notes: string[] = [];
    if (oneSide.length) {
      notes.push(
        `### Not compared (${oneSide.length})`,
        oneSide.map((c) => `- ${c.title}: ${c.note ?? 'one side only'}`).join('\n'),
      );
    }
    const domains = [...new Set(this.cases.map((c) => c.domain))].sort();
    const markdown = markdownReport({
      title: 'Contract differential',
      legacy: labels.legacy,
      new: labels.new,
      stats: [
        ['domains', domains.join(', ')],
        ['cases compared', compared.length],
        ['identical', compared.filter((c) => c.differences.length === 0).length],
        [
          'only explained differences',
          compared.filter((c) => c.differences.length > 0 && c.differences.every((d) => d.explainedBy))
            .length,
        ],
        ['not compared', oneSide.length],
      ],
      differences: all,
      unusedRules: ex.unusedRules,
      notes,
    });
    return { markdown, unexplained: all.filter((d) => !d.explainedBy).length };
  }
}

function applyFrame(f: Frame, aliases: [RegExp | string, string][]) {
  const e = applyAliases({ method: 'GET', url: '', status: 101, frames: [f] }, aliases);
  return e.frames?.[0]?.data ?? f.data;
}
