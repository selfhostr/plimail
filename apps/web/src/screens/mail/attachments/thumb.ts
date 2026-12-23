// The first page of a document for its tile: a PDF's first page drawn, or a text's first lines. Asked only once
// the tile is near the screen and only for files small enough; the bytes and pdf.js load then, never before. A
// file that cannot be drawn keeps its icon.
import { route } from '@plimail/client';
import { useQuery } from '@tanstack/react-query';
import { type RefObject, useEffect, useState } from 'react';
import { api } from '../../../app/api.ts';
import { type Attachment, type PreviewKind, previewKind } from '../attachmentFiles.ts';

export type DocThumb = { kind: 'image'; url: string } | { kind: 'text'; lines: string[] } | null;
type Kept = { kind: 'image'; blob: Blob } | { kind: 'text'; lines: string[] } | null;

/** Above this, a tile keeps its icon: reading megabytes to draw 176 px is not worth it. */
const MAX_THUMB_BYTES = 8 * 1024 * 1024;
const DRAWN: ReadonlySet<PreviewKind> = new Set(['pdf', 'docx', 'text', 'markdown', 'csv']);

/** Whether a file of this kind and size gets a look at its first page. */
export function hasThumb(a: Pick<Attachment, 'type' | 'filename' | 'size'>): boolean {
  const kind = previewKind(a);
  return !!kind && DRAWN.has(kind) && a.size > 0 && a.size <= MAX_THUMB_BYTES;
}

/** True once the element has come near the screen; stays true. */
export function useSeen(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setSeen(true);
      },
      { rootMargin: '200px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, seen]);
  return seen;
}

/** Where a file's bytes come from, for the tile and the viewer alike: the mail's attachment route, or a chat file's own address. */
export type ThumbSource = {
  /** Keeps one file's picture apart from another's in the cache. */
  key: readonly unknown[];
  load: (signal: AbortSignal) => Promise<Uint8Array>;
};

export function useDocThumb(
  messageId: string,
  a: Attachment,
  ref: RefObject<Element | null>,
  enabled: boolean,
): DocThumb {
  return useThumb(
    a,
    ref,
    enabled,
    {
      key: ['attachment.thumb', messageId, a.part],
      load: async (signal) =>
        (await api.call(
          route('mail.getAttachment'),
          { params: { id: messageId, part: a.part } },
          { signal },
        )) as Uint8Array,
    },
  ).thumb;
}

/** The first page of any file the viewer opens: `settled` says the answer is in (a null `thumb` then means it cannot be drawn). */
export function useThumb(
  a: Attachment,
  ref: RefObject<Element | null>,
  enabled: boolean,
  source: ThumbSource,
): { thumb: DocThumb; settled: boolean } {
  const kind = previewKind(a);
  const wanted = enabled && hasThumb(a);
  const seen = useSeen(ref);
  const query = useQuery({
    queryKey: source.key,
    enabled: wanted && seen,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 5 * 60_000,
    retry: false,
    queryFn: async ({ signal }): Promise<Kept> => {
      if (!kind) return null;
      const bytes = (await source.load(signal)) as Uint8Array<ArrayBuffer>;
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const { firstPageThumbnail } = await import('../preview/thumbnail.ts');
      const thumb = await firstPageThumbnail(kind, buffer, 176, signal);
      if (thumb?.kind !== 'image') return thumb ?? null;
      // The cache keeps the picture, each tile its own address of it.
      URL.revokeObjectURL(thumb.url);
      return { kind: 'image', blob: thumb.blob };
    },
  });
  const kept = wanted ? (query.data ?? null) : null;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (kept?.kind !== 'image') return;
    const u = URL.createObjectURL(kept.blob);
    setUrl(u);
    return () => {
      URL.revokeObjectURL(u);
      setUrl(null);
    };
  }, [kept]);
  const thumb: DocThumb =
    kept?.kind === 'text' ? kept : kept?.kind === 'image' && url ? { kind: 'image', url } : null;
  return { thumb, settled: query.isSuccess || query.isError };
}
