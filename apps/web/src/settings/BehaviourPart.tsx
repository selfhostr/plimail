import { t } from '../strings.ts';
import { Row, Select, Toggle } from './Controls.tsx';
import s from './Fields.module.css';
import { type AfterRemove, useGeneral } from './prefs.ts';

/** Courrier > Comportement: how the mail screen answers an action. */
export function BehaviourPart() {
  const h = useGeneral();
  return (
    <div className={`${s.page} ${s.card}`}>
      <Row label={t.general.undoNotices} info={t.general.undoNoticesHint}>
        {(aria) => (
          <Toggle
            {...aria}
            checked={h.general.undoNotices}
            onChange={(undoNotices) => h.patch.mutate({ undoNotices })}
          />
        )}
      </Row>
      <Row label={t.general.afterRemove}>
        {(aria) => (
          <Select<AfterRemove>
            {...aria}
            value={h.general.afterRemove}
            onChange={(afterRemove) => h.patch.mutate({ afterRemove })}
            options={[
              { value: 'list', label: t.general.afterRemoveList },
              { value: 'next', label: t.general.afterRemoveNext },
              { value: 'previous', label: t.general.afterRemovePrevious },
            ]}
          />
        )}
      </Row>
    </div>
  );
}
