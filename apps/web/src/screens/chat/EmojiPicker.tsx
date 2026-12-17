// The emoji button of the composer: a grid of common emoji (nothing to load, no dependency); a click puts the
// emoji at the caret of the text.
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import s from './Chat.module.css';
import { IconSmile } from './icons.tsx';
import { EMOJI_GRID } from './model.ts';
import { tc } from './strings.ts';

export function EmojiButton({ onPick }: { onPick: (emoji: string) => void }) {
  return (
    <DialogTrigger>
      <Button className={s.toolButton} aria-label={tc.emoji}>
        <IconSmile />
      </Button>
      <Popover placement="top start" offset={8} className={s.gifPopover}>
        <Dialog aria-label={tc.emoji} className={s.emojiDialog}>
          {({ close }) =>
            EMOJI_GRID.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={s.paletteButton}
                aria-label={emoji}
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
