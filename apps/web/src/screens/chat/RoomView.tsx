// A voice room in the Discussions page: tiles of who is in it (a ring for who speaks, the microphone; a click opens
// the person's menu), the shared screens (one large, the others in a strip), and one bar with the controls. The
// call itself lives above the router (rooms/controller.ts); this is its view, and a preview of the room when the
// user is not in it.
import { Button, cx, EmptyState, IconButton } from '@plimail/ui';
import { memo, type ReactNode, useEffect, useRef, useState } from 'react';
import { Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { CallControls, Tip } from '../../rooms/CallControls.tsx';
import { CameraVideo } from '../../rooms/CameraVideo.tsx';
import { joinCall } from '../../rooms/callStore.ts';
import {
  attachShare,
  canChooseOutput,
  chooseCamera,
  chooseDenoise,
  chooseMic,
  chooseOutput,
  dismissNotice,
  leave,
  refreshDevices,
  startAudio,
  useCall,
} from '../../rooms/controller.ts';
import s from '../../rooms/Rooms.module.css';
import type { RoomPerson, RoomShare } from '../../rooms/types.ts';
import { clickOpens, type MenuPoint, menuOn } from '../calendar/ContextMenu.tsx';
import { Avatar } from './Avatar.tsx';
import { type ChatRoom, useRooms } from './api.ts';
import { BotAvatar } from './BotAvatar.tsx';
import b from './Bots.module.css';
import { safeStatusUrl } from './botCommands.ts';
import chat from './Chat.module.css';
import {
  IconFullscreen,
  IconHeadphones,
  IconLock,
  IconMicOff,
  IconRoom,
  IconScreen,
  IconSliders,
} from './icons.tsx';
import { tb } from './moreStrings.ts';
import { type MenuPerson, usePersonMenu } from './PersonMenu.tsx';
import { tc } from './strings.ts';

type Tile = {
  identity: string;
  name: string;
  userId: string | null;
  local: boolean;
  muted: boolean;
  deafened?: boolean;
  speaking: boolean;
  sharing: boolean;
  /** The picture to show instead of the avatar; null outside the call. */
  camera: string | null;
  /** A bot: what it says it does. It is never muted and never listens, whatever the media say. */
  bot?: { status: { text: string; url: string | null } | null };
};

/** What a bot's tile says: its text, as a link when it gives a page (https only). */
function BotStatus({
  name,
  status,
  compact,
}: {
  name: string;
  status: { text: string; url: string | null } | null;
  compact: boolean;
}) {
  if (!status) return null;
  const href = safeStatusUrl(status.url);
  return (
    <span
      className={cx(b.tileStatus, compact && b.tileStatusCompact)}
      role="status"
      aria-label={tb.room.status(name)}
      title={status.text}
    >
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

/**
 * The large view: a shared screen, or a camera someone took there (`zoom`, the identity). The people are small tiles in
 * the strip, with the other screens; the whole picture is shown, never cut. A camera is left by a click on it or by
 * Escape (`onZoom(null)`), a screen by choosing another one.
 */
function Stage({
  shares,
  cameras,
  zoom,
  onZoom,
  people,
}: {
  shares: readonly RoomShare[];
  /** Who is filmed, to name and mirror the zoomed camera. */
  cameras: ReadonlyMap<string, { name: string; local: boolean; camera: string }>;
  zoom: string | null;
  onZoom: (identity: string | null) => void;
  /** The small tiles, but the zoomed person's. */
  people: ReactNode;
}) {
  const r = tc.rooms;
  const [picked, setPicked] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === stage.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const cam = zoom ? cameras.get(zoom) : undefined;
  const focus = cam
    ? undefined
    : (shares.find((x) => x.id === picked) ?? shares.find((x) => !x.local) ?? shares[0]);
  if (!cam && !focus) return null;
  const others = shares.filter((x) => x !== focus);
  const label = (x: RoomShare) => (x.local ? r.yourShare : r.shareOf(x.name));
  return (
    <section className={s.shares} aria-label={r.shares}>
      <div ref={stage} className={s.stage}>
        {cam && zoom ? (
          <>
            <CameraVideo
              key={`${zoom}:${cam.camera}`}
              identity={zoom}
              camera={cam.camera}
              mirrored={cam.local}
              label={r.cameraOf(cam.name)}
              contain
            />
            <button
              type="button"
              className={s.stageZoomed}
              aria-label={r.unzoomCamera(cam.name)}
              onClick={() => onZoom(null)}
            />
          </>
        ) : (
          focus && <ShareVideo key={focus.id} share={focus} className={s.video} />
        )}
        <div className={s.stageBar}>
          <span className={s.stageLabel}>{cam ? r.cameraOf(cam.name) : focus ? label(focus) : ''}</span>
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
              onClick={() => {
                setPicked(x.id);
                onZoom(null);
              }}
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

type TileProps = {
  tile: Tile;
  room: ChatRoom;
  compact?: boolean;
  /** Takes the person's camera to the large view (a filmed tile is then a button). */
  onZoom?: ((identity: string) => void) | undefined;
  openPerson: (person: MenuPerson) => (at: MenuPoint) => void;
};

const sameTile = (a: TileProps, b: TileProps) =>
  a.room === b.room &&
  a.compact === b.compact &&
  a.onZoom === b.onZoom &&
  a.openPerson === b.openPerson &&
  (Object.keys(a.tile) as (keyof Tile)[]).every((k) => a.tile[k] === b.tile[k]);

/** Memoised on what it shows: a speaker's ring moves one tile, not all of them. */
const PersonTile = memo(function PersonTile({ tile, room, compact = false, onZoom, openPerson }: TileProps) {
  const r = tc.rooms;
  const menu = openPerson({
    name: tile.name,
    userId: tile.bot ? null : tile.userId,
    room: { id: room.id, identity: tile.identity, muted: tile.muted, canManage: room.canManage },
  });
  return (
    <li
      className={cx(
        s.tile,
        compact && s.tileCompact,
        tile.camera && s.tileFilmed,
        tile.speaking && s.tileSpeaking,
      )}
      data-speaking={tile.speaking ? '' : undefined}
      data-decoration-zone=""
    >
      <span className={s.tileAvatar}>
        {tile.camera ? (
          <CameraVideo
            identity={tile.identity}
            camera={tile.camera}
            mirrored={tile.local}
            label={r.cameraOf(tile.name)}
          />
        ) : tile.bot ? (
          <BotAvatar fill />
        ) : (
          <Avatar name={tile.name} userId={tile.userId ?? undefined} plain bigDecoration />
        )}
      </span>
      <span className={s.tileName}>
        <span>{tile.name}</span>
        {tile.local && <span className={s.tileYou}>({r.you})</span>}
        {tile.bot && <span className={b.tileBadge}>{tb.badge}</span>}
        <span className={s.tileFlags}>
          {tile.deafened && !tile.bot ? (
            <span role="img" aria-label={r.deafened} title={r.deafened}>
              <IconHeadphones off size={16} />
            </span>
          ) : (
            tile.muted &&
            !tile.bot && (
              <span role="img" aria-label={r.muted} title={r.muted}>
                <IconMicOff size={16} />
              </span>
            )
          )}
          {tile.sharing && (
            <span className={s.tileLive} role="img" aria-label={r.sharing} title={r.sharing}>
              <IconScreen size={16} />
            </span>
          )}
        </span>
      </span>
      {tile.speaking && <span className={s.srOnly}>{r.speaking}</span>}
      {tile.camera && onZoom && (
        <button
          type="button"
          className={s.tileZoom}
          aria-label={r.zoomCamera(tile.name)}
          onClick={() => onZoom(tile.identity)}
        />
      )}
      {!tile.local && (
        <button
          type="button"
          className={s.tileButton}
          aria-label={r.personMenu(tile.name)}
          aria-haspopup="dialog"
          onClick={clickOpens(menu)}
          {...menuOn(menu)}
        />
      )}
      {tile.bot && <BotStatus name={tile.name} status={tile.bot.status} compact={compact} />}
    </li>
  );
}, sameTile);

function Devices() {
  const r = tc.rooms;
  const mics = useCall((c) => c.mics);
  const outputs = useCall((c) => c.outputs);
  const cams = useCall((c) => c.cams);
  const prefs = useCall((c) => c.prefs);
  return (
    <DialogTrigger onOpenChange={(open) => open && void refreshDevices()}>
      <Tip text={r.devices}>
        <IconButton icon={<IconSliders />} aria-label={r.devices} className={s.control} />
      </Tip>
      <Popover placement="top" offset={16}>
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
          {cams.length > 0 && (
            <label className={s.deviceField}>
              {r.camera}
              <select
                className={s.select}
                value={prefs.camId ?? ''}
                onChange={(e) => void chooseCamera(e.target.value || null)}
              >
                <option value="">{r.defaultDevice}</option>
                {cams.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          )}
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

/** The one bar of the room: the call's buttons, with the choice of devices before « leave ». */
const Controls = () => (
  <CallControls look="room">
    <Devices />
  </CallControls>
);

export function RoomView({ roomId, selfId }: { roomId: string; selfId: string }) {
  const r = tc.rooms;
  const rooms = useRooms(true);
  const call = useCall();
  const { openPerson, personMenu } = usePersonMenu();
  const room = rooms.data?.rooms.find((x) => x.id === roomId);
  // The camera someone took to the large view; it ends by itself when their video stops or they leave.
  const [zoomed, setZoomed] = useState<string | null>(null);
  const zoomLive = zoomed !== null && call.people.some((p) => p.identity === zoomed && p.camera !== null);
  useEffect(() => {
    if (zoomed !== null && !zoomLive) setZoomed(null);
  }, [zoomed, zoomLive]);
  useEffect(() => {
    if (zoomed === null) return;
    const onKey = (e: KeyboardEvent) => {
      // In full screen, Escape belongs to the browser: it leaves full screen first.
      if (e.key === 'Escape' && !document.fullscreenElement) setZoomed(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [zoomed]);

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
            {call.phase === 'failed' ? <Button onPress={leave}>{r.dismiss}</Button> : <Controls />}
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
  const serverDeaf = new Set(room.participants.filter((p) => p.deafened).map((p) => p.identity));
  const tiles: Tile[] = live
    ? call.people.map((p: RoomPerson) => ({
        identity: p.identity,
        name: p.name,
        userId: p.local ? selfId : p.identity,
        local: p.local,
        muted: p.muted && !isBot(p.identity),
        deafened: p.local ? p.deafened === true : serverDeaf.has(p.identity),
        speaking: p.speaking,
        sharing: p.sharing,
        camera: p.camera,
        ...botOf(p.identity),
      }))
    : room.participants.map((p) => ({
        identity: p.identity,
        name: p.name,
        userId: p.userId,
        local: p.userId === selfId,
        muted: p.muted && p.kind !== 'bot',
        deafened: p.deafened === true,
        speaking: false,
        sharing: p.sharingScreen,
        camera: null,
        ...botOf(p.identity),
      }));
  // A bot takes no place of the room's limit.
  const peopleCount = tiles.filter((t) => !t.bot).length;
  const sharing = live && call.shares.length > 0;
  const zoom = live && zoomLive ? zoomed : null;
  const staged = sharing || zoom !== null;
  const cameras = new Map(
    tiles.flatMap((t) =>
      t.camera ? [[t.identity, { name: t.name, local: t.local, camera: t.camera }] as const] : [],
    ),
  );
  const failed = inThis && call.phase === 'failed' && call.problem !== null;
  const status =
    live && call.phase !== 'connected'
      ? r.state[call.phase === 'reconnecting' ? 'reconnecting' : 'joining']
      : '';

  return (
    <div className={s.page}>
      <header className={s.head}>
        <IconRoom />
        <h2 className={s.title}>{room.name}</h2>
        <span className={s.sub} role="status">
          {/* A steady call shows in the controls: only screen readers are told. */}
          {live && !status ? <span className={s.srOnly}>{r.state.connected}</span> : status}
        </span>
        <span className={s.sub}>
          {!inThis && room.access !== 'org' && `${r.locked} `}
          {room.limit !== null && r.count(peopleCount, room.limit)}
        </span>
      </header>
      <div className={cx(s.body, staged && s.bodyShare)}>
        {failed && call.problem && (
          <p className={cx(s.alert, s.alertBad)} role="alert">
            <span className={s.alertText}>{r.problems[call.problem]}</span>
            {room.canJoin && call.problem !== 'gone' && (
              <Button onPress={() => joinCall(room.id, room.name)}>{r.join}</Button>
            )}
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
        {staged && (
          <Stage
            shares={call.shares}
            cameras={cameras}
            zoom={zoom}
            onZoom={setZoomed}
            people={tiles
              .filter((t) => t.identity !== zoom)
              .map((t) => (
                <PersonTile
                  key={t.identity}
                  tile={t}
                  room={room}
                  openPerson={openPerson}
                  onZoom={setZoomed}
                  compact
                />
              ))}
          />
        )}
        {staged ? null : tiles.length > 0 ? (
          <ul
            className={cx(
              s.grid,
              tiles.length > 4 && s.gridMany,
              tiles.some((t) => t.camera) && s.gridFilmed,
            )}
            aria-label={r.participants}
          >
            {tiles.map((t) => (
              <PersonTile key={t.identity} tile={t} room={room} openPerson={openPerson} onZoom={setZoomed} />
            ))}
          </ul>
        ) : (
          <p className={s.joinHint}>{room.canJoin ? r.empty : r.locked}</p>
        )}
      </div>
      <div className={s.dock}>
        {live ? (
          <Controls />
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
      {personMenu}
    </div>
  );
}
