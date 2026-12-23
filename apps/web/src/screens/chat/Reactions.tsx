// The reactions of a message: a button on hover that opens a small palette of common emoji, and under the text a
// chip per emoji with its count. A click on a chip puts the user's own on or takes it off. The tooltip names who
// reacted (the first ten, `users`): "Claire, Julien and you", "Claire, you and 3 others".
import type { ChatReaction } from '@plimail/contract';
import { cx } from '@plimail/ui';
import { Button, Dialog, DialogTrigger, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import { locale } from '../../i18n/core.ts';
import { BurstLazy } from '../../reactions/BurstLazy.tsx';
import m from '../../reactions/motion.module.css';
import { useChipMotion } from '../../reactions/motion.ts';
import s from './Chat.module.css';
import { IconMore, IconReact } from './icons.tsx';
import { formatWho, REACTION_PALETTE, reactionWho } from './model.ts';
import { tc } from './strings.ts';

/** The tooltip of a reaction chip: the names when the server gave them, else the count. */
export function reactionTip(r: ChatReaction, selfId: string | undefined): string {
  const who = reactionWho(r, selfId);
  return who
    ? formatWho(who, { you: tc.you, others: tc.reactionOthers }, locale())
    : tc.reactionTip(r.count, r.me);
}

export function ReactionChips({
  reactions,
  selfId,
  onToggle,
}: {
  reactions: readonly ChatReaction[];
  selfId: string | undefined;
  onToggle: (emoji: string, add: boolean) => void;
}) {
  // The list is always known here (a message with none draws nothing): what is there at the start does not move.
  const { rows } = useChipMotion(reactions);
  if (rows.length === 0) return null;
  return (
    <ul className={s.reactions} aria-label={tc.reactionPalette}>
      {rows.map(({ chip: r, motion }) => (
        <li key={r.emoji}>
          <button
            type="button"
            className={cx(s.reaction, m.chip, r.me && s.reactionMine)}
            data-motion={motion}
            aria-pressed={r.me}
            aria-label={tc.reactionChip(r.emoji, r.count, r.me)}
            title={reactionTip(r, selfId)}
            disabled={motion === 'leaving'}
            onClick={() => onToggle(r.emoji, !r.me)}
          >
            <span className={m.glyph} aria-hidden="true">
              {r.emoji}
            </span>
            <span className={cx(s.reactionCount, m.count)} aria-hidden="true">
              {r.count}
            </span>
            <BurstLazy emoji={r.emoji} motion={motion} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The « add a reaction » button of a message and its palette. */
export function ReactionPicker({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <DialogTrigger>
      <Button className={s.toolButton} aria-label={tc.react}>
        <IconReact />
      </Button>
      <Popover placement="top end" offset={4} className={s.palettePopover}>
        <Dialog aria-label={tc.reactionPalette} className={s.palette}>
          {({ close }) =>
            REACTION_PALETTE.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={s.paletteButton}
                aria-label={tc.reactWith(emoji)}
                onClick={() => {
                  onPick(emoji);
                  close();
                }}
              >
                {emoji}
              </button>
            ))
          }
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

/** The « Plus » of a message: copy the text, and for one's own message edit it or delete it. */
export function MessageMenu({
  text,
  onEdit,
  onDelete,
  deleteLabel = tc.deleteMessage,
}: {
  text: string;
  /** Given for one's own message only. */
  onEdit?: (() => void) | undefined;
  onDelete?: (() => void) | undefined;
  /** The wording of the delete item (a reply of a post is not « le message »). */
  deleteLabel?: string;
}) {
  return (
    <MenuTrigger>
      <Button className={s.toolButton} aria-label={tc.more}>
        <IconMore />
      </Button>
      <Popover placement="bottom end" offset={4} className={s.menuPopover}>
        <Menu aria-label={tc.more} className={s.menu}>
          <MenuItem
            id="copy"
            textValue={tc.copyText}
            className={s.menuItem}
            isDisabled={text === ''}
            onAction={() => void navigator.clipboard?.writeText(text)}
          >
            <span className={s.menuLabel}>{tc.copyText}</span>
          </MenuItem>
          {onEdit && (
            <MenuItem id="edit" textValue={tc.edit} className={s.menuItem} onAction={onEdit}>
              <span className={s.menuLabel}>{tc.edit}</span>
            </MenuItem>
          )}
          {onDelete && (
            <MenuItem
              id="delete"
              textValue={deleteLabel}
              className={cx(s.menuItem, s.menuDanger)}
              onAction={onDelete}
            >
              <span className={s.menuLabel}>{deleteLabel}</span>
            </MenuItem>
          )}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
