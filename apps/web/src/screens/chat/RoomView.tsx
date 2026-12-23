// A voice room in the Discussions page: tiles of who is in it (a ring for who speaks, the microphone, a local
// volume), the shared screens (one large, the others in a strip), the choice of devices, and the controls. The
// call itself lives above the router (rooms/controller.ts); this is its view, and a preview of the room when the
// user is not in it.
import { Button, cx, EmptyState, IconButton } from '@plimail/ui';
import { useNavigate } from '@tanstack/react-router';
import { memo, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  Button as AriaButton,
  Dialog,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
} from 'react-aria-components';
import { CallControls } from '../../rooms/CallControls.tsx';
import { joinCall } from '../../rooms/callStore.ts';
import {
  attachShare,
  canChooseOutput,
  chooseDenoise,
  chooseMic,
  chooseOutput,
  dismissNotice,
  leave,
  refreshDevices,
  setVolume,
  startAudio,
  useCall,
} from '../../rooms/controller.ts';
import s from '../../rooms/Rooms.module.css';
import type { RoomPerson, RoomShare } from '../../rooms/types.ts';
import { Avatar } from './Avatar.tsx';
import { type ChatRoom, useMembers, useMuteParticipant, useRemoveParticipant, useRooms } from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import b from './Bots.module.css';
import { safeStatusUrl } from './botCommands.ts';
import chat from './Chat.module.css';
import { IconFullscreen, IconLock, IconMicOff, IconMore, IconRoom, IconScreen } from './icons.tsx';
import { tb } from './moreStrings.ts';
import { RoomDialog } from './RoomDialog.tsx';
import { tc } from './strings.ts';

type Tile = {
  identity: string;
  name: string;
  userId: string | null;
  local: boolean;
  muted: boolean;
  speaking: boolean;
  sharing: boolean;
  /** A bot: what it says it does. It is never muted and never listens, whatever the media say. */
  bot?: { status: { text: string; url: string | null } | null };
};

/** What a bot's tile says: its text, as a link when it gives a page (https only). */
function BotStatus({ name, status }: { name: string; status: { text: string; url: string | null } | null }) {
  if (!status) return null;
  const href = safeStatusUrl(status.url);
  return (
    <span className={b.tileStatus} role="status" aria-label={tb.room.status(name)}>
      {href ? (
        <a className={b.tileLink} href={href} target="_blank" rel="noopener noreferrer">
          {status.text}
        </a>
      ) : (
        status.text
      )}
    </span>
  );
}

function ShareVideo({ share, className }: { share: RoomShare; className?: string | undefined }) {
  const ref = useRef<HTMLVideoElement>(null);
  const id = share.id;
  useEffect(() => {
    const el = ref.current;
    return el ? attachShare(id, el) : undefined;
  }, [id]);
  // Muted: the sound of a share reaches the ears through the call's audio elements, not through this one.
  return <video ref={ref} className={className} autoPlay playsInline muted />;
}

function Shares({ shares, people }: { shares: readonly RoomShare[]; people: ReactNode }) {
  const r = tc.rooms;
  const [picked, setPicked] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === stage.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const focus = shares.find((x) => x.id === picked) ?? shares.find((x) => !x.local) ?? shares[0];
  if (!focus) return null;
  const others = shares.filter((x) => x !== focus);
  const label = (x: RoomShare) => (x.local ? r.yourShare : r.shareOf(x.name));
  return (
    <section className={s.shares} aria-label={r.shares}>
      <div ref={stage} className={s.stage}>
        <ShareVideo key={focus.id} share={focus} className={s.video} />
        <div className={s.stageBar}>
          <span className={s.stageLabel}>{label(focus)}</span>
          {typeof document !== 'undefined' && document.fullscreenEnabled && (
            <IconButton
              icon={<IconFullscreen exit={full} />}
              className={s.stageButton}
              aria-label={full ? r.exitFullscreen : r.fullscreen}
              onPress={() => {
                if (full) void document.exitFullscreen();
                else void stage.current?.requestFullscreen();
              }}
            />
          )}
        </div>
      </div>
      <ul className={s.strip} aria-label={r.participants}>
        {others.map((x) => (
          <li key={x.id}>
            <button
              type="button"
              className={s.thumb}
              aria-label={r.watch(x.name)}
              onClick={() => setPicked(x.id)}
            >
              <ShareVideo share={x} />
              <span className={s.thumbName}>{label(x)}</span>
            </button>
          </li>
        ))}
        {people}
      </ul>
    </section>
  );
}

const sameTile = (
  a: { tile: Tile; live: boolean; room: ChatRoom; compact?: boolean; onError: () => void },
  b: typeof a,
) =>
  a.live === b.live &&
  a.room === b.room &&
  a.compact === b.compact &&
  a.onError === b.onError &&
  (Object.keys(a.tile) as (keyof Tile)[]).every((k) => a.tile[k] === b.tile[k]);

/** Memoised on what it shows: a speaker's ring moves one tile, not all of them. */
const PersonTile = memo(function PersonTile({
  tile,
  live,
  room,
  compact = false,
  onError,
}: {
  tile: Tile;
  live: boolean;
  room: ChatRoom;
  compact?: boolean;
  onError: () => void;
}) {
  const r = tc.rooms;
  const volume = useCall((c) => c.prefs.volumes[tile.identity] ?? 1);
  const mute = useMuteParticipant(room.id);
  const remove = useRemoveParticipant(room.id);
  const manage = live && !tile.local && room.canManage;
  const failed = () => onError();
  return (
    <li
      className={cx(s.tile, compact && s.tileCompact, tile.speaking && s.tileSpeaking)}
      data-speaking={tile.speaking ? '' : undefined}
    >
      <span className={s.tileAvatar}>
        {tile.bot ? <BotAvatar fill /> : <Avatar name={tile.name} userId={tile.userId ?? undefined} plain />}
      </span>
      <span className={s.tileName}>
        <span>{tile.name}</span>
        {tile.local && <span className={chat.roomMeta}>({r.you})</span>}
        {tile.bot && <span className={b.tileBadge}>{tb.room.isBot}</span>}
        <span className={s.tileFlags}>
          {tile.muted && !tile.bot && (
            <span role="img" aria-label={r.muted} title={r.muted}>
              <IconMicOff size={16} />
            </span>
          )}
          {tile.sharing && (
            <span className={s.tileLive} role="img" aria-label={r.sharing} title={r.sharing}>
              <IconScreen size={16} />
            </span>
          )}
        </span>
      </span>
      {tile.bot && <BotStatus name={tile.name} status={tile.bot.status} />}
      {tile.speaking && <span className={s.srOnly}>{r.speaking}</span>}
      {live && !tile.local && (
        <span className={s.tileMenu}>
          <DialogTrigger>
            <AriaButton className={chat.toolButton} aria-label={r.personMenu(tile.name)}>
              <IconMore />
            </AriaButton>
            <Popover placement="bottom end" offset={4}>
              <Dialog aria-label={r.personMenu(tile.name)} className={s.personPanel}>
                <label className={s.deviceField}>
                  {r.volume(tile.name)}
                  <input
                    type="range"
                    className={s.volume}
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(volume * 100)}
                    aria-valuetext={`${Math.round(volume * 100)} %`}
                    onChange={(e) => setVolume(tile.identity, Number(e.target.value) / 100)}
                  />
                </label>
                {manage && (
                  <>
                    {!tile.bot && (
                      <Button
                        isDisabled={tile.muted}
                        onPress={() => mute.mutate(tile.identity, { onError: failed })}
                      >
                        {r.muteThem}
                      </Button>
                    )}
                    <Button
                      className={s.panelDanger}
                      aria-label={tile.bot ? tb.room.removeLabel(tile.name) : undefined}
                      onPress={() => remove.mutate(tile.identity, { onError: failed })}
                    >
                      {tile.bot ? tb.room.remove : r.removeThem}
                    </Button>
                  </>
                )}
              </Dialog>
            </Popover>
          </DialogTrigger>
        </span>
      )}
    </li>
  );
}, sameTile);

function Devices() {
  const r = tc.rooms;
  const mics = useCall((c) => c.mics);
  const outputs = useCall((c) => c.outputs);
  const prefs = useCall((c) => c.prefs);
  return (
    <DialogTrigger onOpenChange={(open) => open && void refreshDevices()}>
      <Button>{r.devices}</Button>
      <Popover placement="bottom end" offset={4}>
        <Dialog aria-label={r.devices} className={s.devices}>
          <label className={s.deviceField}>
            {r.microphone}
            <select
              className={s.select}
              value={prefs.micId ?? ''}
              onChange={(e) => void chooseMic(e.target.value || null)}
            >
              <option value="">{r.defaultDevice}</option>
              {mics.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
          <label className={s.denoise}>
            <input
              type="checkbox"
              checked={prefs.denoise}
              onChange={(e) => void chooseDenoise(e.target.checked)}
              aria-describedby="room-denoise-hint"
            />
            <span>
              {r.denoise}
              <small id="room-denoise-hint">{r.denoiseHint}</small>
            </span>
          </label>
          {canChooseOutput() && (
            <label className={s.deviceField}>
              {r.output}
              <select
                className={s.select}
                value={prefs.outId ?? ''}
                onChange={(e) => void chooseOutput(e.target.value || null)}
              >
                <option value="">{r.defaultDevice}</option>
                {outputs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

export function RoomView({ roomId, selfId }: { roomId: string; selfId: string }) {
  const r = tc.rooms;
  const navigate = useNavigate();
  const rooms = useRooms(true);
  const members = useMembers().data?.members ?? [];
  const call = useCall();
  const [editing, setEditing] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);
  const onTileError = useCallback(() => setActionFailed(true), []);
  const room = rooms.data?.rooms.find((x) => x.id === roomId);

  if (!room) {
    // The list did not load (or has no such room) while a call to this room runs: the call must stay in hand.
    const mine = call.roomId === roomId && call.phase !== 'idle';
    if (mine) {
      return (
        <div className={s.page}>
          <header className={s.head}>
            <IconRoom />
            <h2 className={s.title}>{call.roomName}</h2>
            <span className={s.sub} role="status">
              {call.phase === 'failed' && call.problem
                ? r.problems[call.problem]
                : r.state[call.phase === 'idle' ? 'joining' : call.phase]}
            </span>
          </header>
          <div className={s.body}>
            {rooms.isError && (
              <p className={cx(s.alert, s.alertBad)} role="alert">
                <span className={s.alertText}>{r.loadError}</span>
                <Button onPress={() => void rooms.refetch()}>{tc.retry}</Button>
              </p>
            )}
          </div>
          <div className={s.dock}>
            {call.phase === 'failed' ? <Button onPress={leave}>{r.dismiss}</Button> : <CallControls large />}
          </div>
        </div>
      );
    }
    return (
      <div className={s.page}>
        <div className={chat.blank}>
          {rooms.isSuccess && (
            <EmptyState level={1} icon={<IconRoom />} title={r.problems.gone} description="" />
          )}
          {rooms.isError && (
            <p className={cx(s.alert, s.alertBad)} role="alert">
              <span className={s.alertText}>{r.loadError}</span>
              <Button onPress={() => void rooms.refetch()}>{tc.retry}</Button>
            </p>
          )}
        </div>
      </div>
    );
  }

  const inThis = call.roomId === roomId && call.phase !== 'idle';
  const live = inThis && call.phase !== 'failed';
  // Who is a bot, and what it says it does, is the server's roster (`chat.rooms`): the media only carry sound.
  const bots = new Map(
    room.participants.flatMap((p) => (p.kind === 'bot' ? [[p.identity, p.status ?? null] as const] : [])),
  );
  // The identity of a bot is `bot:<id>` (specs/api/chat-bots.md#voice): known from the media before the roster is read.
  const isBot = (identity: string) => bots.has(identity) || identity.startsWith('bot:');
  const botOf = (identity: string): Pick<Tile, 'bot'> =>
    isBot(identity) ? { bot: { status: bots.get(identity) ?? null } } : {};
  const tiles: Tile[] = live
    ? call.people.map((p: RoomPerson) => ({
        identity: p.identity,
        name: p.name,
        userId: p.local ? selfId : p.identity,
        local: p.local,
        muted: p.muted && !isBot(p.identity),
        speaking: p.speaking,
        sharing: p.sharing,
        ...botOf(p.identity),
      }))
    : room.participants.map((p) => ({
        identity: p.identity,
        name: p.name,
        userId: p.userId,
        local: p.userId === selfId,
        muted: p.muted && p.kind !== 'bot',
        speaking: false,
        sharing: p.sharingScreen,
        ...botOf(p.identity),
      }));
  // A bot takes no place of the room's limit.
  const peopleCount = tiles.filter((t) => !t.bot).length;
  const sharing = live && call.shares.length > 0;
  const failed = inThis && call.phase === 'failed' && call.problem !== null;
  const status = live ? r.state[call.phase === 'reconnecting' ? 'reconnecting' : 'connected'] : '';

  return (
    <div className={s.page}>
      <header className={s.head}>
        <IconRoom />
        <h2 className={s.title}>{room.name}</h2>
        <span className={s.sub} role="status">
          {status}
          {room.access !== 'org' && !status && r.locked}
          {room.limit !== null && ` · ${r.count(peopleCount, room.limit)}`}
        </span>
        {live && <Devices />}
        {room.canManage && (
          <Button onPress={() => setEditing(true)} aria-label={`${r.settings} : ${room.name}`}>
            {r.settings}
          </Button>
        )}
      </header>
      <div className={cx(s.body, sharing && s.bodyShare)}>
        {failed && call.problem && (
          <p className={cx(s.alert, s.alertBad)} role="alert">
            <span className={s.alertText}>{r.problems[call.problem]}</span>
            {room.canJoin && call.problem !== 'gone' && (
              <Button onPress={() => joinCall(room.id, room.name)}>{r.join}</Button>
            )}
          </p>
        )}
        {actionFailed && (
          <p className={cx(s.alert, s.alertBad)} role="alert">
            <span className={s.alertText}>{r.actionFailed}</span>
            <Button onPress={() => setActionFailed(false)}>{r.dismiss}</Button>
          </p>
        )}
        {live && call.notice && (
          <p className={s.alert} role="status">
            <span className={s.alertText}>{r.notices[call.notice]}</span>
            <Button onPress={dismissNotice}>{r.dismiss}</Button>
          </p>
        )}
        {live && call.playbackBlocked && (
          <p className={s.alert} role="status">
            <span className={s.alertText}>{r.soundBlocked}</span>
            <Button variant="primary" onPress={() => void startAudio()}>
              {r.enableSound}
            </Button>
          </p>
        )}
        {sharing && (
          <Shares
            shares={call.shares}
            people={tiles.map((t) => (
              <PersonTile key={t.identity} tile={t} live={live} room={room} onError={onTileError} compact />
            ))}
          />
        )}
        {sharing ? null : tiles.length > 0 ? (
          <ul className={s.grid} aria-label={r.participants}>
            {tiles.map((t) => (
              <PersonTile key={t.identity} tile={t} live={live} room={room} onError={onTileError} />
            ))}
          </ul>
        ) : (
          <p className={s.joinHint}>{room.canJoin ? r.empty : r.locked}</p>
        )}
      </div>
      <div className={s.dock}>
        {live ? (
          <CallControls large />
        ) : room.canJoin ? (
          <>
            <p className={s.joinHint}>{r.joinHint}</p>
            <Button variant="primary" onPress={() => joinCall(room.id, room.name)}>
              {r.join}
            </Button>
          </>
        ) : (
          <p className={s.joinHint}>
            <IconLock /> {r.locked}
          </p>
        )}
      </div>
      {editing && (
        <RoomDialog
          room={room}
          members={members}
          selfId={selfId}
          onClose={() => setEditing(false)}
          onDeleted={() => void navigate({ to: '/chat' })}
        />
      )}
    </div>
  );
}
