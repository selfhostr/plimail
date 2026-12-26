import type { ChatAttachment } from '@plimail/contract';
import { fireEvent, render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { MessageAttachments, pictureUrl } from './Attachments.tsx';

const photo: ChatAttachment = {
  id: 'a',
  filename: 'plage.jpg',
  contentType: 'image/jpeg',
  size: 5_000_000,
  width: 4000,
  height: 3000,
  inline: true,
  url: '/api/chat/conversations/c/attachments/a',
};

it('draws a photo from its small picture, unless that would show', () => {
  expect(pictureUrl(photo, 1)).toBe(`${photo.url}/thumbnail`);
  expect(pictureUrl(photo, 2)).toBe(`${photo.url}/thumbnail`);
  // Not sharp enough for this screen, already small, or something a JPEG would lose.
  expect(pictureUrl(photo, 3)).toBe(photo.url);
  expect(pictureUrl({ ...photo, size: 90_000 }, 1)).toBe(photo.url);
  for (const contentType of ['image/png', 'image/gif', 'image/webp'])
    expect(pictureUrl({ ...photo, contentType }, 1)).toBe(photo.url);
});

it('falls back on the file when the small picture does not come', () => {
  const { container } = render(
    <MessageAttachments attachments={[photo]} conversationId="c" author="Claire" />,
  );
  const img = container.querySelector('img') as HTMLImageElement;
  expect(img.getAttribute('src')).toBe(`${photo.url}/thumbnail`);
  fireEvent.error(img);
  expect(img.getAttribute('src')).toBe(photo.url);
});

it('says that a file was not in the restored backup, and offers neither the file nor a picture of it', () => {
  const { container, getByText } = render(
    <MessageAttachments
      attachments={[{ ...photo, inline: false, missing: true }]}
      conversationId="c"
      author="Claire"
    />,
  );
  expect(getByText('plage.jpg')).toBeTruthy();
  expect(getByText('Fichier absent de la sauvegarde restaurée')).toBeTruthy();
  expect(container.querySelector('a, img, button')).toBeNull();
});
