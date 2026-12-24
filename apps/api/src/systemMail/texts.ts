/** What each language file holds. Short sentences, one idea each; names of settings as the web shows them. */
export type SecurityChange = 'password_changed' | 'passkey_added' | 'totp_enabled' | 'totp_disabled';
export type SignedOutWhy = 'reset' | 'password' | 'revoked';

type WithLink = { subject: string; intro: string[]; button: string; outro: string[] };

export type MailTexts = {
  /** To the person who has just typed their password. */
  signInCode: { subject: string; label: string; body: string[] };
  verification: {
    subject: (code: string) => string;
    label: string;
    body: (address: string, minutes: number) => string[];
  };
  reset: WithLink;
  /** To an address nobody has proven yet: it names no account. */
  recoveryConfirm: WithLink;
  recoveryChanged: { subject: string; body: (username: string, now: string | null) => string[] };
  security: {
    subject: string;
    what: Record<SecurityChange, (username: string) => string>;
    from: (ip: string) => string;
    notYou: string;
  };
  signedOut: {
    subject: string;
    what: (username: string) => string;
    why: Record<SignedOutWhy, string>;
    after: string[];
  };
  deletion: { subject: string; body: (username: string, date: string) => string[] };
  invite: { subject: string; intro: string[]; button: string; outro: (days: number) => string[] };
  /** The pages behind the link of `recoveryConfirm`. */
  page: {
    home: string;
    invalid: { title: string; text: string };
    confirm: { title: string; text: (address: string, username: string) => string; button: string };
    taken: { title: string; text: string };
    done: { title: string; text: (address: string, username: string) => string };
  };
};
