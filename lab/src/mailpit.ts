import pg from 'pg';
import { lab } from './constants.ts';

export interface MailpitMessage {
  ID: string;
  Subject: string;
  From: { Address: string };
  To: { Address: string }[];
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(lab.mailpitApi + path, {
    ...init,
    headers: { 'content-type': 'application/json' },
  });
  if (!res.ok) throw new Error(`mailpit ${init?.method ?? 'GET'} ${path}: ${res.status} ${await res.text()}`);
  return res;
}

export async function messages(): Promise<MailpitMessage[]> {
  const body = (await (await api('/api/v1/messages')).json()) as { messages: MailpitMessage[] };
  return body.messages;
}

export async function clearMessages(): Promise<void> {
  await api('/api/v1/messages', { method: 'DELETE' });
}

/**
 * Make the SMTP server answer with `code` (for example 421 or 451) at `trigger`.
 * Needs `MP_ENABLE_CHAOS=true`, which compose.yml sets.
 */
export async function chaos(
  code: number,
  trigger: 'Authentication' | 'Sender' | 'Recipient' = 'Sender',
  probability = 100,
): Promise<void> {
  await api('/api/v1/chaos', {
    method: 'PUT',
    body: JSON.stringify({ [trigger]: { ErrorCode: code, Probability: probability } }),
  });
}

export async function resetChaos(): Promise<void> {
  await api('/api/v1/chaos', {
    method: 'PUT',
    body: JSON.stringify({
      Authentication: { ErrorCode: 0, Probability: 0 },
      Sender: { ErrorCode: 0, Probability: 0 },
      Recipient: { ErrorCode: 0, Probability: 0 },
    }),
  });
}

/** Arbitrary key of the Postgres advisory lock that serialises the tests which use Mailpit's chaos mode. */
const CHAOS_LOCK = 7_024_001;

/**
 * Run `fn` while no other run of the lab tests is using Mailpit. Chaos is a setting of the whole server,
 * so a run that switches it on refuses the mail of another that is sending; they queue on a Postgres
 * advisory lock of the lab instead. Chaos is always reset before the lock is released.
 */
export async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const holder = new pg.Client({ connectionString: lab.postgresUrl });
  await holder.connect();
  try {
    await holder.query('SELECT pg_advisory_lock($1)', [CHAOS_LOCK]);
    try {
      return await fn();
    } finally {
      await resetChaos().catch(() => {});
    }
  } finally {
    // closing the session releases the lock, even when the unlock itself could not be sent
    await holder.end().catch(() => {});
  }
}
