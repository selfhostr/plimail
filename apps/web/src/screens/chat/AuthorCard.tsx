// A member's job title and custom status where the chat names them: under their name in the member list, in the
// header of a direct conversation, and on the card that opens from an author's name.
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { Avatar } from './Avatar.tsx';
import { type ChatMember, statusOfMember, useMember } from './api.ts';
import s from './Chat.module.css';
import { activeStatus, statusLine } from './profile.ts';
import { tc } from './strings.ts';

/** « Gérant · 🏖️ En vacances »: what to say of a member beside the name, '' when there is nothing. */
export function profileText(member: Pick<ChatMember, 'jobTitle' | 'customStatus'> | undefined): string {
  const status = activeStatus(member);
  return [member?.jobTitle, status ? statusLine(status) : null].filter(Boolean).join(' · ');
}

/** The job title and the status of a member, one line each, under their name. */
export function MemberLines({ member }: { member: ChatMember }) {
  const status = activeStatus(member);
  return (
    <>
      {member.jobTitle && <span className={s.memberSub}>{member.jobTitle}</span>}
      {status && <span className={s.memberSub}>{statusLine(status)}</span>}
    </>
  );
}

/**
 * The author of a message. A member of the organisation opens their card (photo, name, what they show, job
 * title, status); a webhook or someone who left is plain text.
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
            <span className={s.authorCardName}>{name}</span>
            <span className={s.profileSub}>{tc.statuses[statusOfMember(member)]}</span>
            <MemberLines member={member} />
          </span>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}
