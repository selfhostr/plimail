import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { Link } from 'react-aria-components';
import { DOCS_URL, SOURCE_URL } from '../../pages/strings.ts';
import { t } from '../../strings.ts';
import s from '../advanced/Advanced.module.css';
import { Group, kit, Panel, Row, TextButton } from '../kit/Kit.tsx';
import { thirdParty, y } from './strings.ts';
import { VersionRow } from './VersionRow.tsx';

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

/** Réglages > Aide et à propos > Aide. */
export function HelpGroup() {
  const navigate = useNavigate();
  return (
    <Group title={y.help}>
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
    </Group>
  );
}

/** The version and whether it is the last one, the source, the licences. */
export function AboutGroup() {
  const [licences, setLicences] = useState(false);
  return (
    <>
      <Group title={t.parts.about} at="about">
        <VersionRow />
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
    </>
  );
}
