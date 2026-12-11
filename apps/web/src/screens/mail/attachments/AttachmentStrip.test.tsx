import { fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentStrip } from './AttachmentStrip.tsx';

const file = (part: string, filename: string, type: string, size = 2048) => ({
  part,
  filename,
  type,
  size,
  risk: null,
});

const files = [
  file('2', 'contrat.pdf', 'application/pdf', 240_000),
  file('3', 'archive.zip', 'application/zip'),
  file('4', 'photo.png', 'image/png'),
];

function strip(over: Partial<Parameters<typeof AttachmentStrip>[0]> = {}) {
  const props = {
    messageId: 'm1',
    files,
    zipHref: '/api/mail/messages/m1/attachments.zip',
    onPreview: vi.fn(),
    onRisky: vi.fn(),
    onRiskyZip: null,
    ...over,
  };
  render(<AttachmentStrip {...props} />);
  return props;
}

describe('the files line under the header', () => {
  it('counts the files, offers « Tout télécharger » and one pastille per file', () => {
    strip();
    expect(screen.getByText('3 pièces jointes')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Tout télécharger' }).getAttribute('href')).toMatch(/\.zip$/);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('234 Ko')).toBeTruthy();
  });

  it('opens the viewer on a file it can preview, and downloads the others', async () => {
    const props = strip();
    await userEvent.click(screen.getByRole('button', { name: /contrat\.pdf/ }));
    expect(props.onPreview).toHaveBeenCalledWith(expect.objectContaining({ part: '2' }));
    expect(screen.getByRole('link', { name: /archive\.zip/ }).getAttribute('download')).toBe('archive.zip');
  });

  it('drags a file out like a tile does, except a risky one', () => {
    strip({
      files: [
        files[0] as (typeof files)[number],
        { ...file('9', 'x.exe', 'application/x-msdownload'), risk: { level: 'danger' } as never },
      ],
    });
    const [ok, risky] = screen.getAllByRole('listitem');
    expect(ok?.getAttribute('draggable')).toBe('true');
    const data: Record<string, string> = {};
    const dt = { setData: (k: string, v: string) => (data[k] = v), effectAllowed: '' };
    fireEvent.dragStart(ok as HTMLElement, { dataTransfer: dt });
    expect(data.DownloadURL).toMatch(/^application\/pdf:contrat\.pdf:http/);
    expect(risky?.getAttribute('draggable')).toBeNull();
  });

  it('names the analysis of a file for a screen reader', () => {
    strip({
      files: [
        {
          ...file('2', 'contrat.pdf', 'application/pdf'),
          scan: { part: '2', verdict: 'warn', scanned: true, reasons: [] },
        } as never,
      ],
    });
    expect(screen.getByRole('button', { name: /contrat\.pdf.*À vérifier/ })).toBeTruthy();
  });

  it('folds what runs past two rows behind « + N autres », which unfolds it', async () => {
    // jsdom has no layout: say that the third pastille sits under the second row.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const clipped = this.tagName === 'LI' && this.textContent?.includes('photo');
      return { top: clipped ? 80 : 0, bottom: clipped ? 108 : 28 } as DOMRect;
    });
    const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(62);
    try {
      strip();
      const more = await screen.findByRole('button', { name: '+ 1 autres' });
      expect(more.getAttribute('aria-expanded')).toBe('false');
      await userEvent.click(more);
      expect(screen.getByRole('button', { name: 'Réduire' }).getAttribute('aria-expanded')).toBe('true');
      expect(within(screen.getByRole('list')).getByRole('button', { name: /photo\.png/ })).toBeTruthy();
    } finally {
      rect.mockRestore();
      client.mockRestore();
    }
  });

  it('has no « + N autres » when everything fits', () => {
    strip();
    expect(screen.queryByRole('button', { name: /autres/ })).toBeNull();
  });
});
