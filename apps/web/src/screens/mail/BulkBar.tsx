// The bar that replaces the search field while messages are selected: what to do with all of them.
import { IconArchive, IconButton, IconClose, IconMail, IconStar, IconTrash } from '@plimail/ui';
import { useRef, useState } from 'react';
import { Toolbar } from 'react-aria-components';
import { t } from '../../strings.ts';
import { MenuIcon } from './actions/MenuIcon.tsx';
import { IconMailOpen, IconMoveTo } from './icons.tsx';
import type { Entry } from './items.ts';
import { LabelFormDialog } from './labels/LabelFormDialogLazy.tsx';
import { LabelPopover } from './labels/LabelMenu.tsx';
import { useLabelActions, useLabelMap, useLabels } from './labels/labels.ts';
import { lb } from './labels/strings.ts';
import s from './MailScreen.module.css';
import { MovePopover, type MoveTarget } from './MoveMenu.tsx';

export function BulkBar({
  selected,
  onClear,
  onRead,
  onStar,
  onArchive,
  onDelete,
  onMove,
}: {
  selected: Entry[];
  onClear: () => void;
  onRead: (read: boolean) => void;
  onStar: (starred: boolean) => void;
  onArchive: () => void;
  onDelete: () => void;
  onMove: (target: MoveTarget) => void;
}) {
  const b = t.bulk;
  const anyUnread = selected.some((e) => !e.isRead);
  const allStarred = selected.every((e) => e.isStarred);
  const accounts = new Set(selected.map((e) => e.accountId));
  const [account] = accounts;
  const moveRef = useRef<HTMLSpanElement>(null);
  const [moving, setMoving] = useState(false);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [labelling, setLabelling] = useState(false);
  const [creating, setCreating] = useState(false);
  const labels = useLabels();
  const names = useLabelMap();
  const labelActions = useLabelActions();

  return (
    <Toolbar aria-label={b.toolbar} className={s.bulk}>
      <IconButton aria-label={b.clear} icon={<IconClose />} onPress={onClear} />
      <span className={s.bulkCount}>{b.count(selected.length)}</span>
      <span className={s.bulkSpacer} />
      <IconButton
        aria-label={anyUnread ? b.markRead : b.markUnread}
        icon={anyUnread ? <IconMailOpen /> : <IconMail />}
        onPress={() => onRead(anyUnread)}
      />
      <IconButton
        aria-label={allStarred ? b.unstar : b.star}
        icon={<IconStar />}
        onPress={() => onStar(!allStarred)}
      />
      <IconButton aria-label={b.archive} icon={<IconArchive />} onPress={onArchive} />
      <IconButton aria-label={b.delete} icon={<IconTrash />} onPress={onDelete} />
      <span ref={labelRef} className={s.anchor}>
        <IconButton
          aria-label={lb.bulk}
          aria-haspopup="menu"
          aria-expanded={labelling}
          icon={<MenuIcon name="label" />}
          onPress={() => setLabelling(true)}
        />
      </span>
      <span ref={moveRef} className={s.anchor}>
        <IconButton
          aria-label={accounts.size > 1 ? b.moveOneAccount : b.move}
          aria-haspopup="menu"
          aria-expanded={moving}
          isDisabled={accounts.size !== 1}
          icon={<IconMoveTo />}
          onPress={() => setMoving(true)}
        />
      </span>
      <LabelPopover
        labels={labels.data ?? []}
        selected={selected.map((e) => e.labels)}
        triggerRef={labelRef}
        isOpen={labelling}
        onOpenChange={setLabelling}
        onToggle={(id) => (id === null ? setCreating(true) : void labelActions.toggle(selected, id, names))}
      />
      {creating ? (
        <LabelFormDialog
          onClose={() => setCreating(false)}
          onSaved={(saved) =>
            void labelActions.apply(
              selected.map((e) => e.id),
              { add: [saved.id] },
              new Map([[saved.id, saved]]),
            )
          }
        />
      ) : null}
      {account ? (
        <MovePopover
          accountId={account}
          currentFolders={[...new Set(selected.map((e) => e.folder))]}
          triggerRef={moveRef}
          isOpen={moving}
          onOpenChange={setMoving}
          onMove={onMove}
        />
      ) : null}
    </Toolbar>
  );
}
