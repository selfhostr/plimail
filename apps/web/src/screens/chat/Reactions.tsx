// The reactions of a message: a button on hover that opens a small palette of common emoji, and under the text a
// chip per emoji with its count. A click on a chip puts the user's own on or takes it off. The names of who
// reacted are not in the contract (only the count and whether the user is one of them): the tooltip says
// "You and 2 others".
import type { ChatReaction } from '@plimail/contract';
import { cx } from '@plimail/ui';
import { Button, Dialog, DialogTrigger, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components';
import s from './Chat.module.css';
import { IconMore, IconReact } from './icons.tsx';
import { REACTION_PALETTE } from './model.ts';
import { tc } from './strings.ts';

export function ReactionChips({
  reactions,
  onToggle,
}: {
  reactions: readonly ChatReaction[];
  onToggle: (emoji: string, add: boolean) => void;
}) {
  if (reactions.length === 0) return null;
  return (
    <ul className={s.reactions} aria-label={tc.reactionPalette}>
      {reactions.map((r) => (
        <li key={r.emoji}>
          <button
            type="button"
            className={cx(s.reaction, r.me && s.reactionMine)}
            aria-pressed={r.me}
            aria-label={tc.reactionChip(r.emoji, r.count, r.me)}
            title={tc.reactionTip(r.count, r.me)}
            onClick={() => onToggle(r.emoji, !r.me)}
          >
            <span aria-hidden="true">{r.emoji}</span>
            <span className={s.reactionCount} aria-hidden="true">
              {r.count}
            </span>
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

/** The « Plus » of a message: for now the text, to copy. */
export function MessageMenu({ text }: { text: string }) {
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
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
