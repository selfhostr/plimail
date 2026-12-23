import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Link } from 'react-aria-components';
import { api } from '../../app/api.ts';
import { DOCS_URL, SOURCE_URL } from '../../pages/strings.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import { t } from '../../strings.ts';
import s from '../advanced/Advanced.module.css';
import { Updates } from '../advanced/AdvancedSection.tsx';
import { Grid, Group, kit, Panel, Row, TextButton } from '../kit/Kit.tsx';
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

/** Réglages > Aide et à propos: the version, the help and the links, the licences. */
export function AboutPart() {
  const navigate = useNavigate();
  const [licences, setLicences] = useState(false);
  const server = useQuery({
    queryKey: ['system.version'],
    queryFn: ({ signal }) => api.call(route('system.version'), {}, { signal }),
    retry: false,
  });
  const serverText = server.isPending ? y.loading : server.isError ? y.unavailable : server.data.version;
  return (
    <Grid>
      <Group title={t.sections.system} bare>
        <Row
          label={y.version}
          hint={
            serverText !== WEB_VERSION && (
              <>
                {y.server} : <span data-testid="server-version">{serverText}</span>
              </>
            )
          }
        >
          <span className={s.mono} data-testid="web-version">
            {WEB_VERSION}
          </span>
        </Row>
        <Updates />
        <Row label={y.help}>
          <TextButton aria-label={`${y.open} : ${y.help}`} onPress={() => void navigate({ to: '/help' })}>
            {y.open}
          </TextButton>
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
        <Row label={y.source}>
          <External href={SOURCE_URL} name={y.source}>
            {y.open}
          </External>
        </Row>
        <Row label={y.licenses}>
          <TextButton aria-label={`${y.open} : ${y.licenses}`} onPress={() => setLicences(true)}>
            {y.open}
          </TextButton>
        </Row>
      </Group>
      <Panel open={licences} title={y.licenses} onClose={() => setLicences(false)}>
        <Row label={y.ownLicense} hint={y.credits}>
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
      </Panel>
    </Grid>
  );
}
