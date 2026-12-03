import { Link } from 'react-aria-components';
import { Group, kit, Row } from '../kit/Kit.tsx';
import { y } from './strings.ts';

/** The way into the administration, in Système: the page itself keeps its own left column. Admins only. */
export function AdminPart() {
  return (
    <Group title={y.adminTitle}>
      <Row label={y.adminTitle} hint={y.adminHint}>
        <Link href="/admin" className={kit.textBtn} aria-label={y.adminOpenLabel}>
          {y.adminOpen}
        </Link>
      </Row>
    </Group>
  );
}
