package io.selfhostr.plimail.core.network

/** What a list row holds for an OpenPGP message the server cannot read: its snippet is this armor line (spec mail.listMessages, « PGP »). */
const val PGP_ENCRYPTED_SNIPPET = "-----BEGIN PGP MESSAGE-----"

/** The snippet is the marker of an encrypted message: screens say « Message chiffré » instead of showing it. */
fun String?.isEncryptedSnippet(): Boolean = this != null && trim().startsWith(PGP_ENCRYPTED_SNIPPET)
