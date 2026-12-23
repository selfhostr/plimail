import { useState } from 'react';
import { Header, Menu, MenuItem, MenuSection, Separator } from 'react-aria-components';
import { type Occurrence, useCalendars } from '../../app/api.ts';
import { t } from '../../strings.ts';
import { type Answer, useActions } from './actions.ts';
import d from './CalendarManage.module.css';
import { type MenuPoint, PointPopover } from './ContextMenu.tsx';
import { Dots } from './EventName.tsx';
import { partsOf, type Shown } from './merge.ts';
import { tc } from './moreStrings.ts';
import { shortWhen } from './whenText.ts';

const ANSWERS: { answer: Answer; label: string }[] = [
  { answer: 'ACCEPTED', label: t.agenda.accept },
  { answer: 'TENTATIVE', label: t.agenda.maybe },
  { answer: 'DECLINED', label: t.agenda.decline },
];

/** The right-click of what stands for several events: which one is meant, then the menu of that one. */
export function SameEventMenu({
  occurrence: o,
  point,
  onClose,
}: {
  occurrence: Shown;
  point: MenuPoint;
  onClose: () => void;
}) {
  const { zone, calendarOf } = useActions();
  const [chosen, setChosen] = useState<Occurrence | null>(null);
  const label = tc.same.choose(o.summary || t.agenda.untitled);
  if (chosen) return <EventMenu occurrence={chosen} point={point} onClose={onClose} />;
  return (
    <PointPopover point={point} onClose={onClose} label={label}>
      <Menu
        className={d.menu}
        aria-label={label}
        autoFocus="first"
        onAction={(key) => setChosen(partsOf(o).find((part) => part.id === key) ?? null)}
      >
        {partsOf(o).map((part) => {
          const calendar = calendarOf(part.calendarId);
          const name = calendar?.displayName ?? calendar?.name ?? '';
          const when = shortWhen(part, zone);
          return (
            <MenuItem key={part.id} id={part.id} className={d.item} textValue={`${name}, ${when}`}>
              <Dots of={[part]} />
              {name}, {when}
            </MenuItem>
          );
        })}
      </Menu>
    </PointPopover>
  );
}

/** The right-click menu of an event: edit, duplicate, delete, another calendar, and the answer to an invitation. */
export function EventMenu({
  occurrence: o,
  point,
  onClose,
}: {
  occurrence: Occurrence;
  point: MenuPoint;
  onClose: () => void;
}) {
  const { edit, remove, reply, duplicate, changeCalendar } = useActions();
  const others = (useCalendars().data ?? []).filter(
    (c) => !c.readOnly && !c.ignored && c.id !== o.calendarId,
  );
  const invited = o.organizer !== null && !o.organizerIsMe && !o.readOnly;
  const title = o.summary || t.agenda.untitled;
  const run = (key: string | number) => {
    const id = String(key);
    if (id === 'edit') edit(o);
    else if (id === 'duplicate') duplicate(o);
    else if (id === 'delete') remove(o);
    else if (id.startsWith('answer:')) reply(o, id.slice(7) as Answer);
    else if (id.startsWith('calendar:')) changeCalendar(o, id.slice(9));
    onClose();
  };
  return (
    <PointPopover point={point} onClose={onClose} label={tc.ctx.event(title)}>
      <Menu
        className={d.menu}
        aria-label={tc.ctx.event(title)}
        autoFocus="first"
        onAction={run}
        onClose={onClose}
      >
        {o.readOnly ? (
          <MenuItem id="readonly" className={d.item} isDisabled>
            {tc.ctx.readOnly}
          </MenuItem>
        ) : (
          <>
            <MenuItem id="edit" className={d.item}>
              {t.agenda.edit}
            </MenuItem>
            <MenuItem id="duplicate" className={d.item}>
              {tc.ctx.duplicate}
            </MenuItem>
            <MenuItem id="delete" className={d.item} data-danger>
              {t.agenda.delete}
            </MenuItem>
          </>
        )}
        {invited && (
          <>
            <Separator className={d.separator} />
            <MenuSection>
              <Header className={d.header}>{tc.ctx.answer}</Header>
              {ANSWERS.map(({ answer, label }) => (
                <MenuItem key={answer} id={`answer:${answer}`} className={d.item}>
                  {label}
                </MenuItem>
              ))}
            </MenuSection>
          </>
        )}
        {!o.readOnly && others.length > 0 && (
          <>
            <Separator className={d.separator} />
            <MenuSection>
              <Header className={d.header}>{tc.ctx.moveTo}</Header>
              {others.map((c) => (
                <MenuItem key={c.id} id={`calendar:${c.id}`} className={d.item}>
                  {c.displayName ?? c.name}
                </MenuItem>
              ))}
            </MenuSection>
          </>
        )}
      </Menu>
    </PointPopover>
  );
}
