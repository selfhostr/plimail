// The call bar, above every screen while a call lasts: room name, connection state, and the controls. It also
// leaves the call when the session locks or ends, and says who comes and goes to screen readers.
import { LockedError, SessionExpiredError } from '@plimail/client';
import { cx, IconButton, IconClose } from '@plimail/ui';
import { Link, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useMe } from '../app/api.ts';
import { IconRoom } from '../screens/chat/icons.tsx';
import { tc } from '../screens/chat/strings.ts';
import { CallControls } from './CallControls.tsx';
import { leave, setAnnouncer, useCall } from './controller.ts';
import s from './Rooms.module.css';

export function CallBar() {
  const r = tc.rooms;
  const me = useMe();
  const viewing = (useSearch({ strict: false }) as { room?: string }).room;
  const phase = useCall((c) => c.phase);
  const roomId = useCall((c) => c.roomId);
  const roomName = useCall((c) => c.roomName);
  const problem = useCall((c) => c.problem);
  const notice = useCall((c) => c.notice);
  const announcement = useCall((c) => c.announcement);
  const locked = me.data?.user.locked === true || me.error instanceof LockedError;
  const expired = me.error instanceof SessionExpiredError;

  useEffect(() => setAnnouncer({ joined: r.joined, left: r.left }));
  // A locked or ended session leaves the call; so does signing out (Shell).
  useEffect(() => {
    if (locked || expired) leave();
  }, [locked, expired]);

  if (!roomId) return null;
  // The view of the room itself shows the same name, state and controls; its announcements stay.
  if (viewing === roomId)
    return (
      <span className={s.srOnly} role="status" aria-live="polite">
        {announcement}
      </span>
    );
  const failed = phase === 'failed';
  return (
    <section className={cx(s.bar, failed && s.barFailed)} aria-label={r.callBar}>
      <IconRoom />
      <Link
        to="/chat"
        search={{ room: roomId }}
        className={s.barName}
        aria-label={`${r.openRoom} : ${roomName}`}
      >
        {roomName}
      </Link>
      <span className={s.barState} role="status">
        {failed && problem ? r.problems[problem] : r.state[phase === 'idle' ? 'joining' : phase]}
        {!failed && notice ? ` · ${r.notices[notice]}` : ''}
      </span>
      <span className={s.srOnly} role="status" aria-live="polite">
        {announcement}
      </span>
      {failed ? (
        <IconButton icon={<IconClose />} aria-label={r.dismiss} className={s.control} onPress={leave} />
      ) : (
        <CallControls />
      )}
    </section>
  );
}

export default CallBar;
