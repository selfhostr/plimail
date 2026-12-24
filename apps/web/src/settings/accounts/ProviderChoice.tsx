// The first screen of a new mail account, in Réglages and at the first run: who hosts the mailbox. One press goes on.
import { IconChevronRight, IconMail } from '@plimail/ui';
import type { ReactNode } from 'react';
import { Button } from 'react-aria-components';
import { kit } from '../kit/Kit.tsx';
import s from './Accounts.module.css';
import { a } from './strings.ts';

export type Provider = 'google' | 'microsoft' | 'other';

/** The « G » in its four colours, as Google's sign-in guidelines give it. */
function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" width={28} height={28} aria-hidden="true" focusable="false">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/** The four squares of Microsoft. */
function MicrosoftLogo() {
  return (
    <svg viewBox="0 0 21 21" width={28} height={28} aria-hidden="true" focusable="false">
      <path fill="#F25022" d="M0 0h10v10H0z" />
      <path fill="#7FBA00" d="M11 0h10v10H11z" />
      <path fill="#00A4EF" d="M0 11h10v10H0z" />
      <path fill="#FFB900" d="M11 11h10v10H11z" />
    </svg>
  );
}

const choices: readonly { id: Provider; name: string; known: string; logo: ReactNode }[] = [
  { id: 'google', name: 'Google', known: 'Gmail', logo: <GoogleLogo /> },
  { id: 'microsoft', name: 'Microsoft', known: 'Outlook, Hotmail', logo: <MicrosoftLogo /> },
  {
    id: 'other',
    name: a.choice.other,
    known: a.choice.otherKnown,
    logo: <IconMail width={28} height={28} aria-hidden="true" />,
  },
];

export function ProviderChoice({ onChoose }: { onChoose: (provider: Provider) => void }) {
  return (
    <ul className={`${s.providers} ${kit.flush}`} aria-label={a.choice.label}>
      {choices.map((c) => (
        <li key={c.id}>
          <Button className={s.provider} onPress={() => onChoose(c.id)}>
            <span className={s.providerLogo}>{c.logo}</span>
            <span className={s.providerText}>
              <span className={s.providerName}>{c.name}</span>
              <span className={s.providerKnown}>{c.known}</span>
            </span>
            <IconChevronRight width={18} height={18} aria-hidden="true" />
          </Button>
        </li>
      ))}
    </ul>
  );
}
