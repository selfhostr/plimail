// The card that opens from an author's name.
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { Avatar } from './Avatar.tsx';
import { statusOfMember, useMember } from './api.ts';
import s from './Chat.module.css';
import { MarkedName } from './ExternalTag.tsx';
import { tc } from './strings.ts';

/**
 * The author of a message. A member of the organisation opens their card (photo, name, what they
 * show); a webhook or someone who left is plain text.
 */
export function AuthorName({ name, userId }: { name: string; userId: string | undefined }) {
  const member = useMember(userId);
  if (!member) return <span className={s.author}>{name}</span>;
  return (
    <DialogTrigger>
      <Button className={s.authorButton}>{name}</Button>
      <Popover placement="bottom start" offset={6} className={s.gifPopover}>
        <Dialog aria-label={name} className={s.authorCard}>
          <Avatar name={name} userId={member.id} />
          <span className={s.profileText}>
            <span className={s.authorCardName}>
              <MarkedName name={name} of={member} />
            </span>
            <span className={s.profileSub}>{tc.statuses[statusOfMember(member)]}</span>
          </span>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
