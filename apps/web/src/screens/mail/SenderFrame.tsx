// The decoration of a person around the avatar of the sender of a mail, only when the server that received the mail
// vouches for the sender (`sender_verified`, specs/api/mail-sender-verified.md). An address alone is typed by the
// sender and proves nothing. Nothing else is shown: no mark, no warning.
import type { ReactNode } from 'react';
import { Frame } from '../chat/decorations/Decoration.tsx';

export function SenderFrame({
  verified,
  email,
  size,
  children,
}: {
  verified: boolean;
  email: string | null | undefined;
  size: number;
  children: ReactNode;
}) {
  return verified ? (
    <Frame address={email} size={size}>
      {children}
    </Frame>
  ) : (
    <>{children}</>
  );
}
