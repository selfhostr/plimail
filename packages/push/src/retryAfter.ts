/** `Retry-After` of a web-push error (delta-seconds or an HTTP date), in ms; null when absent or unreadable. */
export function retryAfterMs(err: unknown, nowMs: number): number | null {
  const headers = (err as { headers?: Record<string, unknown> })?.headers;
  if (!headers || typeof headers !== 'object') return null;
  const raw = Object.entries(headers).find(([k]) => k.toLowerCase() === 'retry-after')?.[1];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - nowMs);
}
