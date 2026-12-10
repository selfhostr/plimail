import { news } from '../../pages/changelog.ts';
import { WEB_VERSION } from '../../pages/version.ts';
import { Empty, Group, Row } from '../kit/Kit.tsx';
import { y } from './strings.ts';

/** Réglages > Système > Quoi de neuf: the notes the panel shows once after an update, to read again. */
export function WhatsNewPart() {
  return (
    <Group title={y.newsIntro(WEB_VERSION)} wide>
      {news().length === 0 && <Empty>{y.newsEmpty}</Empty>}
      {news().map((n) => (
        <Row key={n.title} label={n.title} hint={n.text} />
      ))}
    </Group>
  );
}
