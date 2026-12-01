export type Vapid = { publicKey: string; privateKey: string; subject: string };

/**
 * Same variables as the old backend, so subscriptions already stored in browsers keep working:
 * they are bound to the VAPID public key they were created with. Null when push is not configured.
 * The subject is VAPID_SUBJECT, else APP_URL, else a placeholder mailto: (a push service needs one).
 */
export function loadVapid(env: Record<string, string | undefined>): Vapid | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const subject = env.VAPID_SUBJECT?.trim() || env.APP_URL?.trim() || 'mailto:admin@mailflow.local';
  return { publicKey, privateKey, subject };
}
