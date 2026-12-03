import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { DOCS_URL, SOURCE_URL } from '../../pages/strings.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import s from '../advanced/Advanced.module.css';
import { Grid, Group, kit, Row } from '../kit/Kit.tsx';
import { DiagnosticsGroup } from './DiagnosticsGroup.tsx';
import { thirdParty, y } from './strings.ts';

function External({ href, name, children }: { href: string; name: string; children: string }) {
  return (
    <Link
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className={kit.textBtn}
      aria-label={`${children} : ${name}`}
    >
      {children}
    </Link>
  );
}

/** Réglages > Système > À propos: the versions, the links, the licences. */
export function AboutPart() {
  const server = useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
    retry: false,
  });
  const serverText = server.isPending ? y.loading : server.isError ? y.unavailable : server.data.version;
  return (
    <Grid>
      <Group title={y.versions}>
        <Row label={y.web}>
          <span className={s.mono} data-testid="web-version">
            {WEB_VERSION}
          </span>
        </Row>
        <Row label={y.server}>
          <span className={s.mono} data-testid="server-version">
            {serverText}
          </span>
        </Row>
        {server.data && (
          <Row label={y.revision}>
            <span className={s.mono}>{server.data.sha.slice(0, 12)}</span>
          </Row>
        )}
      </Group>
      <DiagnosticsGroup />
      <Group title={y.links}>
        <Row label={y.source}>
          <External href={SOURCE_URL} name={y.source}>
            {y.open}
          </External>
        </Row>
        <Row label={y.docs}>
          <External href={DOCS_URL} name={y.docs}>
            {y.open}
          </External>
        </Row>
        <Row label={y.issues}>
          <External href={`${SOURCE_URL}/issues`} name={y.issues}>
            {y.open}
          </External>
        </Row>
      </Group>
      <Group title={y.licenses} hint={y.credits} wide>
        <Row label={y.ownLicense} hint={y.ownLicenseText}>
          <span className={s.mono}>MIT</span>
        </Row>
        {thirdParty.map((d) => (
          <Row key={d.name} label={d.name}>
            <span className={s.mono}>{d.license}</span>
            <External href={d.url} name={d.name}>
              {y.open}
            </External>
          </Row>
        ))}
      </Group>
    </Grid>
  );
}
