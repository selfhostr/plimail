// Writes the test vectors of PGPCore with OpenPGP.js, the library the web app uses, so the phone is tested
// against what the browser produces. Test keys only. Run from an empty directory with openpgp installed:
//   npm i openpgp@6.3.2 && node generate.mjs <out dir>
import { webcrypto } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as openpgp from 'openpgp';

const out = process.argv[2] ?? '.';
mkdirSync(out, { recursive: true });
const write = (name, data) => writeFileSync(`${out}/${name}`, data);
const CRLF = '\r\n';
const crlf = (s) => s.replace(/\r?\n/g, CRLF);

async function key(name, email, passphrase) {
  const { privateKey } = await openpgp.generateKey({
    type: 'ecc',
    curve: 'curve25519Legacy',
    userIDs: [{ name, email }],
    format: 'object',
  });
  const locked = await openpgp.encryptKey({ privateKey, passphrase });
  return { privateKey, armoredPrivate: locked.armor(), armoredPublic: privateKey.toPublic().armor() };
}

// The passphrase of a `login` key, as apps/web/src/pgp/secret.ts derives it.
async function loginSecret(password, saltBase64) {
  const enc = new TextEncoder();
  const label = enc.encode('plimail/pgp-key-passphrase/v1:');
  const saltBytes = Buffer.from(saltBase64, 'base64');
  const salt = new Uint8Array(label.length + saltBytes.length);
  salt.set(label);
  salt.set(saltBytes, label.length);
  const base = await webcrypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await webcrypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 1_000_000 },
    base,
    256,
  );
  return `v1.${Buffer.from(bits).toString('base64url')}`;
}

const alice = await key('Alice Test', 'alice@example.test', 'alice passphrase');
const bob = await key('Bob Test', 'bob@example.test', 'bob passphrase');
const mallory = await key('Mallory Test', 'mallory@example.test', 'mallory passphrase');
const salt = 'q83vEjRWeJq83vEjRWeJqw==';
const loginPassphrase = await loginSecret('bob login password', salt);
const bobLogin = await key('Bob Test', 'bob@example.test', loginPassphrase);

write('alice.pub.asc', alice.armoredPublic);
write('alice.sec.asc', alice.armoredPrivate);
write('bob.pub.asc', bob.armoredPublic);
write('bob.sec.asc', bob.armoredPrivate);
write('bob-login.pub.asc', bobLogin.armoredPublic);
write('bob-login.sec.asc', bobLogin.armoredPrivate);
write('mallory.pub.asc', mallory.armoredPublic);
write(
  'login.json',
  `${JSON.stringify({ password: 'bob login password', salt, passphrase: loginPassphrase }, null, 2)}\n`,
);

const head = (extra) =>
  crlf(`From: Alice Test <alice@example.test>
To: Bob Test <bob@example.test>
Subject: ...
Date: Mon, 07 Dec 2026 10:00:00 +0000
Message-ID: <${Math.random().toString(36).slice(2)}@example.test>
MIME-Version: 1.0
${extra}`);

const text = crlf('Bonjour Bob,\n\nLe rendez-vous est confirm=C3=A9 =C3=A0 14 h.\n\nAlice\n');
const textPart =
  crlf(`Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

`) + text;

async function signDetached(bytes, signer) {
  const message = await openpgp.createMessage({ binary: bytes });
  return openpgp.sign({
    message,
    signingKeys: signer,
    detached: true,
    format: 'armored',
    config: { preferredHashAlgorithm: openpgp.enums.hash.sha256 },
  });
}

async function signedEntity(entity, signer, boundary = 'sig-boundary-1') {
  const sig = await signDetached(new TextEncoder().encode(entity), signer);
  return (
    crlf(`Content-Type: multipart/signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="${boundary}"

This is an OpenPGP/MIME signed message (RFC 4880 and 3156)
--${boundary}
`) +
    entity +
    crlf(`
--${boundary}
Content-Type: application/pgp-signature; name="signature.asc"
Content-Disposition: attachment; filename="signature.asc"

`) +
    crlf(sig) +
    crlf(`
--${boundary}--
`)
  );
}

function encryptedMime(armored, boundary = 'enc-boundary-1') {
  return (
    crlf(`Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="${boundary}"

This is an OpenPGP/MIME encrypted message (RFC 4880 and 3156)
--${boundary}
Content-Type: application/pgp-encrypted
Content-Description: PGP/MIME version identification

Version: 1

--${boundary}
Content-Type: application/octet-stream; name="encrypted.asc"
Content-Description: OpenPGP encrypted message
Content-Disposition: inline; filename="encrypted.asc"

`) +
    crlf(armored) +
    crlf(`
--${boundary}--
`)
  );
}

async function encrypt(bytes, { to, signer, wildcard }) {
  const message = await openpgp.createMessage({ binary: bytes });
  return openpgp.encrypt({
    message,
    encryptionKeys: to,
    ...(signer ? { signingKeys: signer } : {}),
    ...(wildcard ? { wildcard: true } : {}),
    format: 'armored',
  });
}

const enc = (s) => new TextEncoder().encode(s);

// 1. multipart/signed over a text part, by Alice.
const signed = await signedEntity(textPart, alice.privateKey);
write('signed.eml', head('').replace(/\r\n$/, '') + CRLF + signed);
// 2. The same with one byte of the signed text changed.
write('signed-tampered.eml', (head('').replace(/\r\n$/, '') + CRLF + signed).replace('14 h', '16 h'));
// 3. Signed by Mallory, whose key the user does not have.
write(
  'signed-unknown.eml',
  head('').replace(/\r\n$/, '') + CRLF + (await signedEntity(textPart, mallory.privateKey)),
);
// 4. A list footer after the signed part: only part of the message is signed.
write(
  'partly-signed.eml',
  head('Content-Type: multipart/mixed; boundary="mixed-1"\r\n') +
    crlf('\n--mixed-1\n') +
    signed +
    crlf('\n--mixed-1\nContent-Type: text/plain; charset=us-ascii\n\nList footer\n--mixed-1--\n'),
);

// 5. PGP/MIME encrypted to Bob, signed by Alice, with an attachment and a protected Subject.
const inner =
  crlf(`Content-Type: multipart/mixed; boundary="inner-1"; protected-headers="v1"
Subject: =?UTF-8?B?UsOpdW5pb24gc2VjcsOodGU=?=

--inner-1
`) +
  textPart +
  crlf(`
--inner-1
Content-Type: application/pdf; name="plan.pdf"
Content-Disposition: attachment; filename="plan.pdf"
Content-Transfer-Encoding: base64

JVBERi0xLjQKJcOkw7zDtsOfCg==
--inner-1--
`);
write(
  'encrypted-signed.eml',
  head(
    encryptedMime(
      await encrypt(enc(inner), {
        to: [bob.privateKey.toPublic(), alice.privateKey.toPublic()],
        signer: alice.privateKey,
      }),
    ),
  ),
);
// 6. Signed, then encrypted (RFC 3156 6.1): the plaintext is itself multipart/signed.
write(
  'encrypted-inner-signed.eml',
  head(
    encryptedMime(
      await encrypt(enc(await signedEntity(textPart, alice.privateKey, 'inner-sig')), {
        to: [bob.privateKey.toPublic()],
      }),
    ),
  ),
);
// 7. Encrypted, not signed, to a hidden recipient (wildcard key ID), HTML only, in ISO-8859-1.
const html = crlf(`Content-Type: text/html; charset=iso-8859-1
Content-Transfer-Encoding: quoted-printable

<html><head><style>p{color:red}</style><script>alert(1)</script></head><body><p>Caf=E9 =E0 10&nbsp;h</p><p>=
Second &amp; dernier<br>paragraphe</p></body></html>
`);
write(
  'encrypted-hidden-html.eml',
  head(encryptedMime(await encrypt(enc(html), { to: [bob.privateKey.toPublic()], wildcard: true }))),
);
// 8. Encrypted to Mallory only: none of Bob's keys opens it.
write(
  'encrypted-other.eml',
  head(encryptedMime(await encrypt(enc(inner), { to: [mallory.privateKey.toPublic()] }))),
);
// 9. Inline: the whole text body is one armored message, encrypted to Bob, signed by Alice.
const inlineEnc = await openpgp.encrypt({
  message: await openpgp.createMessage({ text: 'Message en ligne chiffré.\n' }),
  encryptionKeys: bob.privateKey.toPublic(),
  signingKeys: alice.privateKey,
  format: 'armored',
});
write('inline-encrypted.eml', head(crlf('Content-Type: text/plain; charset=us-ascii\n\n')) + crlf(inlineEnc));
// 10. Inline cleartext signature by Alice over the whole body.
const clear = await openpgp.sign({
  message: await openpgp.createCleartextMessage({ text: 'Texte signé en clair.\nDeuxième ligne.' }),
  signingKeys: alice.privateKey,
  format: 'armored',
});
write(
  'inline-signed.eml',
  head(crlf('Content-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n')) + crlf(clear),
);
// 11. A cleartext-signed block quoted in the middle of an ordinary reply: the reply is not signed.
write(
  'inline-quoted.eml',
  head(crlf('Content-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: 8bit\n\n')) +
    crlf(`Voici ce qu'il m'a envoyé :\n\n${clear}\n\nÀ bientôt`),
);
// 12. An ordinary message.
write('plain.eml', head(crlf('Content-Type: text/plain; charset=us-ascii\n\nNothing to see here.\n')));
