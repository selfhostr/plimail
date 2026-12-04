// Makes src/mocks/pgpKeys.ts: OpenPGP keys and mails for the MSW mailbox, so the reader and the composer can be
// seen decrypting and verifying without a server. Run: `node scripts/pgp-fixtures.ts > src/mocks/pgpKeys.ts`.
// The keys are throwaway ones that protect nothing; the passphrase of the user's key is "plimail-demo".
import * as openpgp from 'openpgp';

const CRLF = '\r\n';
// Keys and signatures are dated before every clock the e2e specs freeze (mail-safety pins 30 Nov 2026): a key created
// "after" the reader's clock is not yet valid, and the verdict turns invalid.
const KEYS_AT = new Date('2026-11-01T09:00:00Z');
const SIGNED_AT = new Date('2026-11-02T09:00:00Z');
const gen = async (email: string, name: string, passphrase?: string) => {
  const { privateKey, publicKey } = await openpgp.generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: [{ name, email }],
    date: KEYS_AT,
    ...(passphrase ? { passphrase } : {}),
    format: 'armored',
  });
  return { privateKey, publicKey };
};

const own = await gen('noe@gmail.test', 'Noé', 'plimail-demo');
const ann = await gen('ann@example.org', 'Ann Lee');
const stranger = await gen('inconnu@elsewhere.test', 'Inconnu');

const header = (from: string, subject: string, id: number) =>
  [
    `From: ${from}`,
    'To: noe@gmail.test',
    `Subject: ${subject}`,
    'Date: Wed, 02 Dec 2026 16:40:00 +0000',
    `Message-ID: <pgp-${id}@example.org>`,
    'MIME-Version: 1.0',
  ].join(CRLF);

const entity = (text: string, withFile: boolean) => {
  const b = '=_inner_b';
  const parts = [
    ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', text].join(CRLF),
  ];
  if (withFile) {
    parts.push(
      [
        'Content-Type: text/plain; name="empreintes.txt"',
        'Content-Disposition: attachment; filename="empreintes.txt"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('A1B2 C3D4 E5F6\n').toString('base64'),
      ].join(CRLF),
    );
  }
  return [
    `Content-Type: multipart/mixed; boundary="${b}"`,
    '',
    ...parts.map((p) => `--${b}${CRLF}${p}`),
    `--${b}--`,
    '',
  ].join(CRLF);
};

const encrypted = async (from: string, id: number, subject: string, text: string, signer: string | null) => {
  const message = await openpgp.createMessage({ binary: Buffer.from(entity(text, true)) });
  const armored = (await openpgp.encrypt({
    message,
    encryptionKeys: await openpgp.readKey({ armoredKey: own.publicKey }),
    ...(signer ? { signingKeys: await openpgp.readPrivateKey({ armoredKey: signer }) } : {}),
    date: SIGNED_AT,
    format: 'armored',
  })) as string;
  const b = '=_outer_b';
  return [
    header(from, subject, id),
    `Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: application/pgp-encrypted',
    '',
    'Version: 1',
    '',
    `--${b}`,
    'Content-Type: application/octet-stream; name="encrypted.asc"',
    '',
    armored.trim().replace(/\r?\n/g, CRLF),
    `--${b}--`,
    '',
  ].join(CRLF);
};

const signed = async (
  from: string,
  id: number,
  subject: string,
  text: string,
  signer: string,
  tamper = false,
) => {
  const part = ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 7bit', '', text].join(
    CRLF,
  );
  const message = await openpgp.createMessage({ binary: Buffer.from(part) });
  const signature = (await openpgp.sign({
    message,
    signingKeys: await openpgp.readPrivateKey({ armoredKey: signer }),
    detached: true,
    date: SIGNED_AT,
    format: 'armored',
  })) as string;
  const b = '=_signed_b';
  return [
    header(from, subject, id),
    `Content-Type: multipart/signed; protocol="application/pgp-signature"; micalg=pgp-sha256; boundary="${b}"`,
    '',
    `--${b}`,
    tamper ? part.replace(text, `${text} (modifié)`) : part,
    `--${b}`,
    'Content-Type: application/pgp-signature; name="signature.asc"',
    '',
    signature.trim().replace(/\r?\n/g, CRLF),
    `--${b}--`,
    '',
  ].join(CRLF);
};

const fingerprint = async (armored: string) =>
  (await openpgp.readKey({ armoredKey: armored })).getFingerprint();

const out = {
  OWN_FINGERPRINT: await fingerprint(own.publicKey),
  ANN_FINGERPRINT: await fingerprint(ann.publicKey),
  OWN_PRIVATE: own.privateKey,
  OWN_PUBLIC: own.publicKey,
  ANN_PUBLIC: ann.publicKey,
  RAW_SIGNED: await signed(
    'Ann Lee <ann@example.org>',
    7903,
    'Clés de la release',
    'Voici les empreintes des clés de la release, signées.',
    ann.privateKey,
  ),
  RAW_ENCRYPTED: await encrypted(
    'Ann Lee <ann@example.org>',
    7904,
    'Rapport chiffré',
    'Bonjour,\n\nLe rapport de sécurité est en pièce jointe. Il ne doit pas circuler en clair.\n\nAnn',
    ann.privateKey,
  ),
  RAW_UNKNOWN: await signed(
    'Inconnu <inconnu@elsewhere.test>',
    7905,
    'Signé par quelqu’un d’inconnu',
    'Ce message est signé, mais personne ici ne connaît cette clé.',
    stranger.privateKey,
  ),
  RAW_TAMPERED: await signed(
    'Ann Lee <ann@example.org>',
    7906,
    'Signature cassée',
    'Le virement est de 100 francs.',
    ann.privateKey,
    true,
  ),
};

console.log('// Generated by scripts/pgp-fixtures.ts. Throwaway keys: they protect nothing.');
for (const [name, value] of Object.entries(out))
  console.log(`export const ${name} = ${JSON.stringify(value)};`);
