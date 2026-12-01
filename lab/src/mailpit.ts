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
