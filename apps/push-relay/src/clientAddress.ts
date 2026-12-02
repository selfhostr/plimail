/**
 * The key the per-client rate limits count under. Behind a trusted proxy it is the last
 * X-Forwarded-For entry, the one the proxy appended: the entries before it are whatever the client
 * sent, and taking the first would let a client pick a fresh key on every request.
 */
export function clientAddress(opts: {
  forwardedFor: string | undefined;
  remote: string | undefined;
  trustProxy: boolean;
}): string {
  const forwarded = opts.trustProxy ? opts.forwardedFor?.split(',').at(-1)?.trim() : undefined;
  return forwarded || opts.remote || 'unknown';
}
