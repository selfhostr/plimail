// The buttons of a call: microphone, sound, screen, leave. In the call panel (in a row, or in a column when the left
// column is folded) and in the bar under the room view, which adds its own before the last.
import { cx, IconButton } from '@plimail/ui';
import type { ReactNode } from 'react';
import { Tooltip, TooltipTrigger } from 'react-aria-components';
import {
  IconCamera,
  IconHangup,
  IconHeadphones,
  IconMic,
  IconMicOff,
  IconScreen,
} from '../screens/chat/icons.tsx';
import { tcs as tc } from '../screens/chat/shellStrings.ts';
import {
  canFilm,
  canShare,
  leave,
  toggleCamera,
  toggleDeafen,
  toggleMute,
  toggleShare,
  useCall,
} from './controller.ts';
import s from './Rooms.module.css';

export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <TooltipTrigger delay={400}>
      {children}
      <Tooltip className={s.tip} offset={8}>
        {text}
      </Tooltip>
    </TooltipTrigger>
  );
}

const looks = { dock: s.controlsDock, column: s.controlsColumn, room: s.controlsRoom };

export function CallControls({ look, children }: { look: keyof typeof looks; children?: ReactNode }) {
  const r = tc.rooms;
  // One value each: a speaker's ring moving in `people` does not draw the buttons again.
  const micMuted = useCall((c) => c.micMuted);
  const deafened = useCall((c) => c.deafened);
  const sharing = useCall((c) => c.people.some((p) => p.local && p.sharing));
  const camera = useCall((c) => c.camera);
  const phase = useCall((c) => c.phase);
  const live = phase === 'connected' || phase === 'reconnecting';
  const mic = micMuted ? r.unmute : r.mute;
  const ear = deafened ? r.undeafen : r.deafen;
  const cam = camera ? r.cameraOff : r.cameraOn;
  const screen = sharing ? r.stopShare : r.share;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form fieldset
    <div className={cx(s.controls, looks[look])} role="group" aria-label={r.callBar}>
      <Tip text={mic}>
        <IconButton
          icon={micMuted ? <IconMicOff /> : <IconMic />}
          aria-label={mic}
          isDisabled={!live}
          className={cx(s.control, micMuted && s.controlOff)}
          onPress={() => void toggleMute()}
        />
      </Tip>
      <Tip text={ear}>
        <IconButton
          icon={<IconHeadphones off={deafened} />}
          aria-label={ear}
          isDisabled={!live}
          className={cx(s.control, deafened && s.controlOff)}
          onPress={() => void toggleDeafen()}
        />
      </Tip>
      {canFilm() && (
        <Tip text={cam}>
          <IconButton
            icon={<IconCamera off={!camera} />}
            aria-label={cam}
            isDisabled={!live}
            className={cx(s.control, camera && s.controlLive)}
            onPress={() => void toggleCamera()}
          />
        </Tip>
      )}
      {canShare() && (
        <Tip text={screen}>
          <IconButton
            icon={<IconScreen />}
            aria-label={screen}
            isDisabled={!live}
            className={cx(s.control, sharing && s.controlLive)}
            onPress={() => void toggleShare()}
          />
        </Tip>
      )}
      {children}
      <Tip text={r.leave}>
        <IconButton
          icon={<IconHangup />}
          aria-label={r.leave}
          className={cx(s.control, s.controlLeave)}
          onPress={leave}
        />
      </Tip>
    </div>
  );
}
