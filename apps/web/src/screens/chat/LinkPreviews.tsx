// The cards of the links in a message (specs/api/chat.md#link-previews): what the page says about itself, as text, and
// its picture through the server. A card opens its link in a new tab; the author of the message may take it off.
// A message that is nothing but one link is one block with its card: the address on top, the page under it.
import type { ChatLinkPreview } from '@plimail/contract';
import { type LinkPart, splitLinks } from '@plimail/contract/chat-markdown';
import { cx, IconClose } from '@plimail/ui';
import { useState } from 'react';
import { useRemovePreview } from './api.ts';
import { IconPlay } from './icons.tsx';
import s from './LinkPreviews.module.css';
import { tc } from './strings.ts';

/** The address of a message that is nothing but one link with its one card: the card then shows it itself. */
export function soleLink(text: string, previews: readonly ChatLinkPreview[] | undefined): LinkPart | null {
  if (previews?.length !== 1) return null;
  const [part, ...rest] = splitLinks(text.trim());
  return part?.href && rest.length === 0 ? part : null;
}

function Card({
  preview,
  link,
  onRemove,
}: {
  preview: ChatLinkPreview;
  link: LinkPart | null | undefined;
  onRemove: (() => void) | undefined;
}) {
  // A picture that does not load leaves the card as if it had none.
  const [broken, setBroken] = useState(false);
  const image = broken ? null : preview.image;
  return (
    <div className={s.item}>
      <a
        className={s.card}
        // A page of the web and nothing else, whatever the server kept.
        href={link?.href ?? (/^https?:\/\//i.test(preview.url) ? preview.url : undefined)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {link && <span className={s.address}>{link.text}</span>}
        <span className={cx(s.body, image && !image.large && s.withThumb)}>
          <span className={s.text}>
            <span className={s.site}>{preview.siteName}</span>
            <span className={s.title}>{preview.title}</span>
            {preview.description && <span className={s.description}>{preview.description}</span>}
          </span>
          {image && (
            <span className={cx(image.large ? s.large : s.thumb, preview.video && s.video)}>
              <img
                src={image.src}
                alt=""
                width={image.width}
                height={image.height}
                // The room announced, even if the site now serves another picture: the list never moves when it loads.
                style={
                  image.large && !preview.video
                    ? { aspectRatio: `${image.width} / ${image.height}` }
                    : undefined
                }
                loading="lazy"
                onError={() => setBroken(true)}
              />
              {preview.video && image.large && (
                <span className={s.play}>
                  <IconPlay />
                </span>
              )}
            </span>
          )}
        </span>
      </a>
      {onRemove && (
        <button
          type="button"
          className={s.remove}
          aria-label={tc.removePreview(preview.title)}
          onClick={onRemove}
        >
          <IconClose size="sm" />
        </button>
      )}
    </div>
  );
}

export function LinkPreviews({
  previews,
  conversationId,
  messageId,
  own,
  link,
}: {
  previews: readonly ChatLinkPreview[] | undefined;
  conversationId: string;
  messageId: string;
  /** The caller wrote the message. */
  own: boolean;
  /** What `soleLink` found: shown on top of the card instead of as the message's text. */
  link?: LinkPart | null;
}) {
  const remove = useRemovePreview(conversationId);
  if (!previews?.length) return null;
  return (
    <div className={s.list}>
      {previews.map((p) => (
        <Card
          key={p.id}
          preview={p}
          link={link}
          onRemove={own ? () => remove.mutate({ messageId, previewId: p.id }) : undefined}
        />
      ))}
    </div>
  );
}
