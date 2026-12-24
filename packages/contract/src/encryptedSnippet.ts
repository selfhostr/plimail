/**
 * An encrypted message is stored with this in place of the start of its text (`messages.snippet`, written at sync and
 * at body fetch): it is how a row remembers it. The API gives it as it is, and nobody is shown it.
 */
const MARKER = '-----BEGIN PGP MESSAGE-----';

/** Whether a snippet stands for an encrypted message: what shows it says so in words, in the reader's language. */
export const isEncryptedSnippet = (snippet: string | null | undefined): boolean =>
  !!snippet?.trimStart().startsWith(MARKER);
