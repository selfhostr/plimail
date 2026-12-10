import { createSecureContext } from 'node:tls';

/** The hybrid key exchange group OpenSSL 3.5 offers by default in TLS 1.3. */
export const PQ_GROUP = 'X25519MLKEM768';

/**
 * True when this OpenSSL knows the hybrid post-quantum group. Local only, no connection is made.
 * It only checks availability: the default `ecdhCurve` stays untouched, because servers without the
 * hybrid (Outlook, iCloud, Zoho) would refuse a client that offered nothing else.
 */
export function postQuantumKeyExchangeAvailable(): boolean {
  try {
    createSecureContext({ ecdhCurve: PQ_GROUP });
    return true;
  } catch {
    return false;
  }
}

/** One boot line saying whether outgoing TLS can negotiate the hybrid group, a warning when it cannot. */
export function logPostQuantumTls(
  log: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void },
  available: boolean = postQuantumKeyExchangeAvailable(),
): void {
  if (available) {
    log.info({ available }, 'tls post-quantum key exchange available');
  } else {
    log.warn(
      { available },
      `tls post-quantum key exchange available: false, ${PQ_GROUP} is missing from this Node/OpenSSL (${process.versions.openssl}); outgoing TLS is no longer protected against record-now-decrypt-later`,
    );
  }
}
