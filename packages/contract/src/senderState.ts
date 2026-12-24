/**
 * What the server that received a mail says of its sender (specs/api/mail-sender-verified.md#three-states):
 * - `verified`: it vouches for the From;
 * - `failed`: it checked, and reports a failure. The only state that refuses or warns;
 * - `unknown`: it said nothing that counts, or nobody looked. Neither a badge nor a warning.
 */
export type SenderState = 'verified' | 'failed' | 'unknown';

/** The state from the two stored or served values (`sender_verified`, `sender_failed`): the only place that reads them. */
export function senderState(
  verified: boolean | null | undefined,
  failed: boolean | null | undefined,
): SenderState {
  if (verified === true) return 'verified';
  return failed === true ? 'failed' : 'unknown';
}
