import { providerHelpOf } from './providerHelp.ts';
import s from './Onboarding.module.css';
import { t } from '../strings.ts';

/** The help block of a known provider: what to enable, which password, and where to do it. */
export function ProviderHelp({ email }: { email: string }) {
  const help = providerHelpOf(email);
  if (!help) return null;
  return (
    <section className={s.help} aria-label={t.providerHelp.title(help.name)}>
      <strong className={s.helpTitle}>{t.providerHelp.title(help.name)}</strong>
      <p className={s.helpText}>{help.intro}</p>
      <ul className={s.helpLinks}>
        {help.links.map(([label, href]) => (
          <li key={href}>
            <a className={s.link} href={href} target="_blank" rel="noreferrer noopener">
              {label}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
