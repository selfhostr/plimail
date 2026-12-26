// The windows and menus of the mail list that an action opens, under their own names, for the code of the first load:
// theirs comes once the first screen is drawn, or when the first one is opened (app/lazy.ts).
import * as lazy from '../../app/lazy.ts';
import { whenOpened } from '../../app/whenOpened.tsx';

export const ConfirmDialog = whenOpened(lazy.ConfirmDialog, (p) => p.open);
export const NameDialog = whenOpened(lazy.NameDialog, (p) => p.open);
export const MovePopover = whenOpened(lazy.MovePopover, (p) => p.isOpen);
export const FolderMovePopover = whenOpened(lazy.FolderMovePopover, (p) => p.isOpen);
export const LabelPopover = whenOpened(lazy.LabelPopover, (p) => p.isOpen);
/** On screen only while open. */
export const ContextMenu = whenOpened(lazy.ContextMenu, () => true);
