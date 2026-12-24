// The call panel, at the foot of the left column on every screen while a call lasts: the room's name (a way back to
// it), what is going on when it is not plainly connected, and the controls. In a folded column it is a narrow card of
// the same buttons, with what it has to say beside it. In the settings it is at the foot of their own column. It also
// leaves the call when the session locks or ends, and says who comes and goes to screen readers.
import { LockedError, SessionExpiredError } from '@plimail/client';
import { Button, cx, IconButton, IconClose } from '@plimail/ui';
import { Link, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useMe } from '../app/api.ts';
import { IconRoom } from '../screens/chat/icons.tsx';
import { tcs as tc } from '../screens/chat/shellStrings.ts';
import { CallControls } from './CallControls.tsx';
import { dismissNotice, leave, setAnnouncer, startAudio, useCall } from './controller.ts';
import s from './Rooms.module.css';

export function CallDock({ compact = false }: { compact?: boolean }) {
  const r = tc.rooms;
  const me = useMe();
  const viewing = (useSearch({ strict: false }) as { room?: string }).room;
  const phase = useCall((c) => c.phase);
  const roomId = useCall((c) => c.roomId);
  const roomName = useCall((c) => c.roomName);
  const problem = useCall((c) => c.problem);
  const notice = useCall((c) => c.notice);
  const blocked = useCall((c) => c.playbackBlocked);
  const announcement = useCall((c) => c.announcement);
  const locked = me.data?.user.locked === true || me.error instanceof LockedError;
  const expired = me.error instanceof SessionExpiredError;

  useEffect(() => setAnnouncer({ joined: r.joined, left: r.left }));
  // A locked or ended session leaves the call; so does signing out (Shell).
  useEffect(() => {
    if (locked || expired) leave();
  }, [locked, expired]);

  if (!roomId) return null;
  const said = (
    <span className={s.srOnly} role="status" aria-live="polite">
      {announcement}
    </span>
  );
  // The view of the room itself shows the same name, state and controls; its announcements stay.
  if (viewing === roomId) return said;
  const failed = phase === 'failed';
  const steady = phase === 'connected';
  const state = failed && problem ? r.problems[problem] : r.state[phase === 'idle' ? 'joining' : phase];
  return (
    <section
      className={cx(s.callDock, compact && s.callDockCompact)}
      aria-label={r.callBar}
      data-phase={phase}
      data-call-dock=""
    >
      <div className={s.callHead}>
        <Link
          to="/chat"
          search={{ room: roomId }}
          className={s.callName}
          aria-label={`${r.openRoom} : ${roomName}`}
          title={compact ? roomName : undefined}
        >
          <IconRoom />
          <span className={s.callNameText}>{roomName}</span>
        </Link>
        {failed && !compact && (
          <IconButton size="sm" icon={<IconClose size="sm" />} aria-label={r.dismiss} onPress={leave} />
        )}
      </div>
      <div className={s.callNotes}>
        <p className={cx(s.callNote, failed && s.callNoteBad, steady && s.srOnly)} role="status">
          <span className={s.alertText}>{state}</span>
          {failed && compact && (
            <IconButton size="sm" icon={<IconClose size="sm" />} aria-label={r.dismiss} onPress={leave} />
          )}
        </p>
        {!failed && notice && (
          <p className={s.callNote} role="status">
            <span className={s.alertText}>{r.notices[notice]}</span>
            <IconButton
              size="sm"
              icon={<IconClose size="sm" />}
              aria-label={r.dismiss}
              onPress={dismissNotice}
            />
          </p>
        )}
        {!failed && blocked && (
          <p className={s.callNote} role="status">
            <span className={s.alertText}>{r.soundBlocked}</span>
            <Button variant="primary" className={s.callSound} onPress={() => void startAudio()}>
              {r.enableSound}
            </Button>
          </p>
        )}
      </div>
      {said}
      {!failed && <CallControls look={compact ? 'column' : 'dock'} />}
    </section>
  );
}
