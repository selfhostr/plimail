import { t } from '../strings.ts';
import { Row, Toggle } from './Controls.tsx';
import s from './Fields.module.css';
import { useGeneral } from './prefs.ts';

/** Courrier > Comportement: how the mail screen answers an action. */
export function BehaviourPart() {
  const h = useGeneral();
  return (
    <div className={s.page}>
      <Row label={t.general.undoNotices} info={t.general.undoNoticesHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.undoNotices}
            onChange={(undoNotices) => h.patch.mutate({ undoNotices })}
          />
        )}
      </Row>
    </div>
  );
}
