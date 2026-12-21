import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Link } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { DOCS_URL, SOURCE_URL } from '../../pages/strings.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import s from '../advanced/Advanced.module.css';
import { Grid, Group, kit, Row, TextButton } from '../kit/Kit.tsx';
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
  const navigate = useNavigate();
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
        <Row
          label={y.server}
          hint={server.data ? `${y.revision} ${server.data.sha.slice(0, 12)}` : undefined}
        >
          <span className={s.mono} data-testid="server-version">
            {serverText}
          </span>
        </Row>
      </Group>
      <Group title={y.links}>
        <Row label={y.help}>
          <TextButton onPress={() => void navigate({ to: '/help' })}>{y.open}</TextButton>
        </Row>
        <Row label={y.docs}>
          <External href={DOCS_URL} name={y.docs}>
            {y.open}
          </External>
        </Row>
        <Row label={y.source}>
          <External href={SOURCE_URL} name={y.source}>
            {y.open}
          </External>
        </Row>
        <Row label={y.issues}>
          <External href={`${SOURCE_URL}/issues`} name={y.issues}>
            {y.open}
          </External>
        </Row>
      </Group>
      <DiagnosticsGroup />
      <Group title={y.licenses} hint={y.credits} wide fold={{ count: thirdParty.length + 1 }}>
        <Row label={y.ownLicense}>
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
