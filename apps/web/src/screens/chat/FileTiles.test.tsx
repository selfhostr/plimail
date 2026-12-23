// The files of a message in the Messagerie: a tile with the first page of a PDF, drawn once the message is near the
// screen and never asked again, the viewer of the mails on a click, and the card when there is nothing to draw.
import type { ChatAttachment } from '@plimail/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageAttachments } from './Attachments.tsx';

const thumbnail = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../mail/preview/thumbnail.ts', () => ({ firstPageThumbnail: thumbnail.fn }));
vi.mock('../mail/AttachmentPreviewLazy.tsx', () => ({
  AttachmentPreview: (p: { attachment: { filename: string } | null; source?: { href: string } }) =>
    p.attachment ? (
      <div role="dialog" aria-label="Visionneuse" data-href={p.source?.href}>
        {p.attachment.filename}
      </div>
    ) : null,
}));

const file = (id: string, filename: string, contentType: string, size = 120_000): ChatAttachment => ({
  id,
  filename,
  contentType,
  size,
  width: null,
  height: null,
  inline: false,
  url: `/api/chat/conversations/c1/attachments/${id}`,
});
const pdf = (id = 'a1', name = 'plan.pdf', size?: number) => file(id, name, 'application/pdf', size);

let fetched: string[];
let observers: ((entries: { isIntersecting: boolean }[]) => void)[];

beforeEach(() => {
  fetched = [];
  observers = [];
  thumbnail.fn.mockReset();
  thumbnail.fn.mockResolvedValue({ kind: 'image', url: 'blob:x', blob: new Blob(['x']) });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      fetched.push(url);
      return new Response(new Uint8Array([1, 2, 3]));
    }),
  );
  URL.createObjectURL = () => 'blob:tile';
  URL.revokeObjectURL = () => {};
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        observers.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(attachments: ChatAttachment[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (
    <QueryClientProvider client={client}>
      <MessageAttachments attachments={attachments} conversationId="c1" author="Claire" />
    </QueryClientProvider>
  );
  const r = render(ui);
  return { ...r, again: () => r.rerender(ui) };
}
const near = () =>
  act(() => {
    for (const cb of observers) cb([{ isIntersecting: true }]);
  });

describe('the files of a message', () => {
  it('reads nothing until the message is near the screen, then draws the first page once', async () => {
    const { again } = show([pdf()]);
    expect(screen.getByRole('button', { name: /plan\.pdf/ })).toBeTruthy();
    expect(fetched).toEqual([]);
    near();
    await waitFor(() => expect(document.querySelector('img')).toBeTruthy());
    again();
    near();
    expect(fetched).toEqual(['/api/chat/conversations/c1/attachments/a1']);
    expect(thumbnail.fn).toHaveBeenCalledTimes(1);
    expect(thumbnail.fn.mock.calls[0]?.[0]).toBe('pdf');
  });

  it('shows the name and the size under the page, and keeps « Télécharger »', async () => {
    show([pdf('a1', 'plan.pdf', 1_500_000)]);
    near();
    await waitFor(() => expect(document.querySelector('img')).toBeTruthy());
    const tile = screen.getByRole('button', { name: /plan\.pdf/ });
    expect(within(tile).getByText('plan.pdf')).toBeTruthy();
    expect(tile.textContent).toMatch(/1[,.]4|1[,.]5/);
    const get = screen.getByRole('link', { name: /plan\.pdf/ });
    expect(get.getAttribute('download')).toBe('plan.pdf');
  });

  it('opens the viewer of the mails on a click, on the file’s own address', async () => {
    const user = userEvent.setup();
    show([pdf()]);
    await user.click(screen.getByRole('button', { name: /plan\.pdf/ }));
    const viewer = screen.getByRole('dialog', { name: 'Visionneuse' });
    expect(viewer.textContent).toBe('plan.pdf');
    expect(viewer.getAttribute('data-href')).toBe('/api/chat/conversations/c1/attachments/a1');
  });

  it('puts two files side by side in one row of tiles', () => {
    show([pdf('a1', 'un.pdf'), pdf('a2', 'deux.pdf')]);
    const tiles = screen.getAllByRole('button').map((b) => b.closest('div'));
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.parentElement).toBe(tiles[1]?.parentElement);
  });

  it('does not read a file that is too big, and keeps the card', () => {
    show([pdf('a1', 'gros.pdf', 20 * 1024 * 1024)]);
    near();
    expect(fetched).toEqual([]);
    expect(screen.getByRole('button', { name: /gros\.pdf/ })).toBeTruthy();
  });

  it('keeps the card, and the download, when the page cannot be drawn', async () => {
    thumbnail.fn.mockResolvedValue(null);
    show([pdf('a1', 'protege.pdf')]);
    near();
    await waitFor(() => expect(thumbnail.fn).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector('[class*="fileCard"]')).toBeTruthy());
    expect(screen.getByRole('link', { name: /protege\.pdf/ }).getAttribute('download')).toBe('protege.pdf');
    near();
    expect(thumbnail.fn).toHaveBeenCalledTimes(1);
  });

  it('opens a spreadsheet in the viewer from its card, without reading it for a picture', async () => {
    const user = userEvent.setup();
    show([file('a3', 'budget.xlsx', 'application/octet-stream')]);
    near();
    await user.click(screen.getByRole('button', { name: /budget\.xlsx/ }));
    expect(screen.getByRole('dialog', { name: 'Visionneuse' }).textContent).toBe('budget.xlsx');
    expect(fetched).toEqual([]);
  });

  it('leaves a file the viewer does not open as a plain download', () => {
    show([file('a4', 'archive.zip', 'application/zip')]);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: /archive\.zip/ }).getAttribute('href')).toBe(
      '/api/chat/conversations/c1/attachments/a4',
    );
  });
});
