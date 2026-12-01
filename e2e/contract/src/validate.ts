import { ErrorBody, type RouteContract } from '@plimail/contract';
import type { z } from 'zod';
import type { HttpResponse } from './http.ts';

export type Check = { ok: true } | { ok: false; problems: string[] };

const MAX_ISSUES = 8;

export function formatIssues(error: z.ZodError, label: string): string[] {
  const lines = error.issues.slice(0, MAX_ISSUES).map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : '(root)';
    return `${label} ${where}: ${issue.message}`;
  });
  if (error.issues.length > MAX_ISSUES)
    lines.push(`${label}: ${error.issues.length - MAX_ISSUES} more issues`);
  return lines;
}

/** Checks the request a fixture is about to send against the route's input schemas. */
export function checkInput(
  route: RouteContract,
  input: { params?: Record<string, string | number>; query?: Record<string, unknown>; body?: unknown },
): Check {
  const problems: string[] = [];
  // The server sees params and query as strings, so that is what the schema gets.
  const asStrings = (record: Record<string, unknown> | undefined) =>
    Object.fromEntries(
      Object.entries(record ?? {})
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => [k, Array.isArray(v) ? v.map(String) : String(v)]),
    );
  const pairs: [string, z.ZodType | undefined, unknown][] = [
    ['params', route.params, asStrings(input.params)],
    ['query', route.query, asStrings(input.query)],
    ['body', route.body, input.body],
  ];
  for (const [label, schema, value] of pairs) {
    if (!schema) continue;
    if (label === 'body' && value === undefined) continue;
    const result = schema.safeParse(value);
    if (!result.success) problems.push(...formatIssues(result.error, `request ${label}`));
  }
  return problems.length ? { ok: false, problems } : { ok: true };
}

export function describeBody(body: unknown): string {
  if (body instanceof Uint8Array) return `<${body.length} bytes>`;
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return text.length > 300 ? `${text.slice(0, 300)}...` : text;
}

/**
 * Checks a response against the route: its status must be documented (and expected), and its body
 * must pass the schema of that status.
 */
export function checkResponse(route: RouteContract, response: HttpResponse, expectStatus?: number): Check {
  const problems: string[] = [];
  const documented = Object.keys(route.responses).map(Number);
  if (expectStatus !== undefined && response.status !== expectStatus) {
    problems.push(`expected status ${expectStatus}, got ${response.status}: ${describeBody(response.body)}`);
  } else if (expectStatus === undefined && response.status >= 400) {
    problems.push(`expected a success, got ${response.status}: ${describeBody(response.body)}`);
  }
  const schema = route.responses[response.status];
  if (!schema) {
    problems.push(
      `status ${response.status} is not documented by the contract (documented: ${documented.join(', ') || 'none'})`,
    );
    return { ok: false, problems };
  }
  const result = schema.safeParse(response.body);
  if (!result.success) problems.push(...formatIssues(result.error, `response ${response.status}`));
  return problems.length ? { ok: false, problems } : { ok: true };
}

/** An unauthenticated call of a session route must be refused with a 401 and an error body. */
export function checkUnauthenticated(route: RouteContract, response: HttpResponse): Check {
  if (response.status !== 401) {
    return { ok: false, problems: [`expected 401 without a session, got ${response.status}`] };
  }
  const schema = route.responses[401] ?? ErrorBody;
  const result = schema.safeParse(response.body);
  return result.success ? { ok: true } : { ok: false, problems: formatIssues(result.error, 'response 401') };
}
