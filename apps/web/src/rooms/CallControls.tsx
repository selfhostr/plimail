// The four buttons of a call: microphone, sound, screen, leave. In the call bar and under the room view.
import { cx, IconButton } from '@plimail/ui';
import { IconHangup, IconHeadphones, IconMic, IconMicOff, IconScreen } from '../screens/chat/icons.tsx';
import { tc } from '../screens/chat/strings.ts';
import { canShare, leave, toggleDeafen, toggleMute, toggleShare, useCall } from './controller.ts';
import s from './Rooms.module.css';

export function CallControls({ large = false }: { large?: boolean }) {
  const r = tc.rooms;
  const { micMuted, deafened, people, phase } = useCall();
  const sharing = people.some((p) => p.local && p.sharing);
  const live = phase === 'connected' || phase === 'reconnecting';
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons, not a form fieldset
    <div className={cx(s.controls, large && s.controlsLarge)} role="group" aria-label={r.callBar}>
      <IconButton
        icon={micMuted ? <IconMicOff /> : <IconMic />}
        aria-label={micMuted ? r.unmute : r.mute}
        aria-pressed={micMuted}
        isDisabled={!live}
        className={cx(s.control, micMuted && s.controlOff)}
        onPress={() => void toggleMute()}
      />
      <IconButton
        icon={<IconHeadphones off={deafened} />}
        aria-label={deafened ? r.undeafen : r.deafen}
        aria-pressed={deafened}
        isDisabled={!live}
        className={cx(s.control, deafened && s.controlOff)}
        onPress={() => void toggleDeafen()}
      />
      {canShare() && (
        <IconButton
          icon={<IconScreen />}
          aria-label={sharing ? r.stopShare : r.share}
          aria-pressed={sharing}
          isDisabled={!live}
          className={cx(s.control, sharing && s.controlLive)}
          onPress={() => void toggleShare()}
        />
      )}
      <IconButton
        icon={<IconHangup />}
        aria-label={r.leave}
        className={cx(s.control, s.controlLeave)}
        onPress={leave}
      />
    </div>
  );
}
