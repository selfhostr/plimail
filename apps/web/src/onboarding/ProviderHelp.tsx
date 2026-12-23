import { t } from '../strings.ts';
import s from './Onboarding.module.css';
import type { HelpProvider } from './providerHelp.ts';

/** The steps to the password a provider asks for, one per line, each a link to where it is done. */
export function ProviderHelp({ provider }: { provider: HelpProvider }) {
  const help = t.providerHelp[provider];
  return (
    <section className={s.help} aria-label={t.providerHelp.title(help.name)}>
      <p className={s.helpText}>{help.intro}</p>
      <ol className={s.helpSteps}>
        {help.links.map(([label, href]) => (
          <li key={href}>
            <a className={s.link} href={href} target="_blank" rel="noreferrer noopener">
              {label}
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
