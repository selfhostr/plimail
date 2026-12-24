// The card that opens from an author's name or photo: the photo large with its decoration, the name and what they
// show. A click on the photo of the card opens it very large.
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogTrigger, Popover } from 'react-aria-components';
import { Avatar } from './Avatar.tsx';
import { type ChatMember, statusOfMember, useMember } from './api.ts';
import s from './Chat.module.css';
import { playOnce } from './decorations/animate.ts';
import { tdc } from './decorations/moreStrings.ts';
import { PhotoLightbox } from './decorations/PhotoLightbox.tsx';
import { MarkedName } from './ExternalTag.tsx';
import { tc } from './strings.ts';

function Card({ name, member, onPhoto }: { name: string; member: ChatMember; onPhoto: () => void }) {
  const photo = useRef<HTMLButtonElement>(null);
  useEffect(() => playOnce(photo.current), []);
  return (
    <Dialog aria-label={name} className={s.authorCard}>
      <Button ref={photo} className={s.authorPhoto} aria-label={tdc.photoOf(name)} onPress={onPhoto}>
        <Avatar name={name} userId={member.id} bigDecoration />
      </Button>
      <span className={s.profileText}>
        <span className={s.authorCardName}>
          <MarkedName name={name} of={member} />
        </span>
        <span className={s.profileSub}>{tc.statuses[statusOfMember(member)]}</span>
      </span>
    </Dialog>
  );
}

/** The trigger (a name or a photo) and the card it opens, with the lightbox the card's photo opens. */
function CardTrigger({
  name,
  member,
  children,
}: {
  name: string;
  member: ChatMember;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [large, setLarge] = useState(false);
  return (
    <>
      <DialogTrigger isOpen={open} onOpenChange={setOpen}>
        {children}
        <Popover placement="bottom start" offset={6} className={s.gifPopover}>
          <Card
            name={name}
            member={member}
            onPhoto={() => {
              setOpen(false);
              setLarge(true);
            }}
          />
        </Popover>
      </DialogTrigger>
      {large && <PhotoLightbox name={name} userId={member.id} onClose={() => setLarge(false)} />}
    </>
  );
}

/**
 * The author of a message. A member of the organisation opens their card (photo, name, what they
 * show); a webhook or someone who left is plain text.
 */
export function AuthorName({ name, userId }: { name: string; userId: string | undefined }) {
  const member = useMember(userId);
  if (!member) return <span className={s.author}>{name}</span>;
  return (
    <CardTrigger name={name} member={member}>
      <Button className={s.authorButton}>{name}</Button>
    </CardTrigger>
  );
}

/** The photo of an author, with its decoration: a click opens the same card. Plain avatar for a non-member. */
export function AuthorAvatar({ name, userId }: { name: string; userId: string | undefined }) {
  const member = useMember(userId);
  if (!member) return <Avatar name={name} userId={userId} />;
  return (
    <CardTrigger name={name} member={member}>
      <Button className={s.avatarButton} aria-label={tdc.openCard(name)}>
        <Avatar name={name} userId={member.id} />
      </Button>
    </CardTrigger>
  );
}
