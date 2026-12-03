import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { Button, Link } from 'react-aria-components';
import { api } from '../app/api.ts';
import { showLayer } from '../palette/openState.ts';
import s from './Pages.module.css';
import { p, SOURCE_URL } from './strings.ts';
import { WEB_VERSION } from './version.ts';

function useServerVersion() {
  return useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
    retry: false,
  });
}

export function AboutPage() {
  const server = useServerVersion();
  const serverText = server.isPending
    ? p.about.loading
    : server.isError
      ? p.about.serverError
      : server.data.version;
  return (
    <div className={s.scroll}>
      <div className={s.column}>
        <div>
          <h1 className={s.title}>{p.about.title}</h1>
          <p className={s.sub}>{p.about.sub}</p>
        </div>
        <section className={s.section} aria-labelledby="about-versions">
          <h2 id="about-versions" className={s.heading}>
            {p.about.versions}
          </h2>
          <dl className={s.ops}>
            <div className={s.op}>
              <dt className={s.opName}>{p.about.web}</dt>
              <dd className={s.opText} data-testid="web-version">
                {WEB_VERSION}
              </dd>
            </div>
            <div className={s.op}>
              <dt className={s.opName}>{p.about.server}</dt>
              <dd className={s.opText} data-testid="server-version">
                {serverText}
              </dd>
            </div>
            {server.data && (
              <div className={s.op}>
                <dt className={s.opName}>{p.about.serverSha}</dt>
                <dd className={s.opText}>
                  <code className={s.code}>{server.data.sha.slice(0, 12)}</code>
                </dd>
              </div>
            )}
          </dl>
          <div>
            <Button className={s.link} onPress={() => showLayer('whatsnew')}>
              {p.about.newsOpen}
            </Button>
          </div>
        </section>
        <section className={s.section} aria-labelledby="about-license">
          <h2 id="about-license" className={s.heading}>
            {p.about.license}
          </h2>
          <p className={s.text}>{p.about.licenseText}</p>
        </section>
        <section className={s.section} aria-labelledby="about-credits">
          <h2 id="about-credits" className={s.heading}>
            {p.about.credits}
          </h2>
          <p className={s.text}>{p.about.creditsText}</p>
          <Link className={s.link} href={SOURCE_URL} target="_blank" rel="noreferrer noopener">
            {p.about.sourceLink}
          </Link>
        </section>
      </div>
    </div>
  );
}
