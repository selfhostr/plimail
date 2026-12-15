import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AttachmentBlock, AttachmentJump, type BlockFile, blockId } from './AttachmentBlock.tsx';

const ID = '00000000-0000-4000-8000-000000000001';

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

const pdf: BlockFile = {
  part: '2',
  filename: 'Offre_76032.pdf',
  type: 'application/pdf',
  size: 184 * 1024,
  risk: null,
};
const zip: BlockFile = { part: '3', filename: 'pieces.zip', type: 'application/zip', size: 2048, risk: null };
const exe: BlockFile = {
  part: '4',
  filename: 'facture.pdf.exe',
  type: 'application/octet-stream',
  size: 4096,
  risk: { level: 'block', ext: 'EXE' },
};

function block(files: BlockFile[], extra: Partial<Parameters<typeof AttachmentBlock>[0]> = {}) {
  const onPreview = vi.fn();
  const onRisky = vi.fn();
  wrap(
    <AttachmentBlock
      messageId={ID}
      files={files}
      zipHref="/zip"
      analysis={{
        label: 'Analysé par Plimail',
        info: 'Ce qui est vérifié',
        infoLabel: "À propos de l'analyse",
      }}
      onPreview={onPreview}
      onRisky={onRisky}
      onRiskyZip={null}
      {...extra}
    />,
  );
  return { onPreview, onRisky };
}

describe('AttachmentBlock', () => {
  it('says how many files, the analysis with its ⓘ, and offers the archive of all', () => {
    block([pdf, zip]);
    const region = screen.getByRole('region', { name: '2 pièces jointes' });
    expect(region.id).toBe(blockId(ID));
    expect(within(region).getByText('Analysé par Plimail')).toBeTruthy();
    expect(within(region).getByRole('button', { name: "À propos de l'analyse" })).toBeTruthy();
    expect(within(region).getByRole('link', { name: 'Tout enregistrer' }).getAttribute('href')).toBe('/zip');
    expect(within(region).getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows what the analysis checks when its ⓘ is clicked or tapped, not only on hover', async () => {
    block([pdf]);
    const info = screen.getByRole('button', { name: "À propos de l'analyse" });
    expect(screen.queryByText('Ce qui est vérifié')).toBeNull();
    fireEvent.click(info);
    expect(await screen.findByText('Ce qui est vérifié')).toBeTruthy();
    expect(info.getAttribute('aria-expanded')).toBe('true');
  });

  it('previews a file that has a preview, with Enregistrer and Ouvrir à part beside it', () => {
    const { onPreview } = block([pdf]);
    fireEvent.click(screen.getByRole('button', { name: 'Aperçu de Offre_76032.pdf, 184 Ko' }));
    expect(onPreview).toHaveBeenCalledWith(pdf);
    expect(screen.getByRole('link', { name: 'Enregistrer Offre_76032.pdf' }).getAttribute('download')).toBe(
      'Offre_76032.pdf',
    );
    const apart = screen.getByRole('link', { name: 'Ouvrir Offre_76032.pdf dans un nouvel onglet' });
    expect(apart.getAttribute('href')).toBe(`/api/mail/messages/${ID}/attachments/2?inline=1`);
    expect(apart.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('downloads a file without a preview from its tile, with no second link and nothing to open apart', () => {
    block([zip]);
    const links = within(screen.getByRole('list')).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toBe(screen.getByRole('link', { name: 'Enregistrer pieces.zip, 2 Ko' }));
    expect(screen.queryByRole('link', { name: /nouvel onglet/ })).toBeNull();
  });

  it('asks before a risky file, and the archive of all when one is risky', () => {
    const onRiskyZip = vi.fn();
    const { onRisky } = block([exe, pdf], { onRiskyZip });
    expect(screen.queryByRole('link', { name: /facture/ })).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: /^Enregistrer facture\.pdf\.exe, 4 Ko, Fichier à risque$/ }),
    );
    expect(onRisky).toHaveBeenCalledWith(exe);
    fireEvent.click(screen.getByRole('button', { name: 'Tout enregistrer' }));
    expect(onRiskyZip).toHaveBeenCalled();
  });

  it('shows the scan seal the reading pane gives', () => {
    block([{ ...pdf, badge: (cls) => <span className={cls} data-testid="seal" /> }]);
    expect(screen.getByTestId('seal').closest('li')?.getAttribute('data-attachment')).toBe('2');
  });

  it('draws nothing without files', () => {
    block([]);
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('AttachmentJump', () => {
  it('is the paperclip and the count, and takes the focus to the files', () => {
    const scrolled = vi.fn();
    wrap(
      <>
        <AttachmentJump messageId={ID} count={2} />
        <section id={blockId(ID)} tabIndex={-1} />
      </>,
    );
    const target = document.getElementById(blockId(ID)) as HTMLElement;
    target.scrollIntoView = scrolled;
    const jump = screen.getByRole('link', { name: '2 pièces jointes, aller aux fichiers' });
    expect(jump.textContent).toBe('2');
    fireEvent.click(jump);
    expect(scrolled).toHaveBeenCalled();
    expect(document.activeElement).toBe(target);
  });

  it('is absent from a mail without files', () => {
    wrap(<AttachmentJump messageId={ID} count={0} />);
    expect(screen.queryByRole('link')).toBeNull();
  });
});

describe('AttachmentBlock drag', () => {
  function dragOf(item: HTMLElement) {
    const data: Record<string, string> = {};
    const dataTransfer = {
      effectAllowed: 'none',
      setData: (k: string, v: string) => {
        data[k] = v;
      },
    };
    fireEvent.dragStart(item, { dataTransfer });
    return data;
  }

  it('carries the file itself (DownloadURL) and the link on the drag of a tile', () => {
    block([pdf]);
    const item = screen.getByRole('listitem');
    expect(item.getAttribute('draggable')).toBe('true');
    const url = `${window.location.origin}/api/mail/messages/${ID}/attachments/2`;
    const data = dragOf(item);
    expect(data.DownloadURL).toBe(`application/pdf:Offre_76032.pdf:${url}`);
    expect(data['text/uri-list']).toBe(url);
    expect(data['text/plain']).toBe(url);
    expect(JSON.parse(data['application/x-plimail-attachment'] ?? '{}')).toMatchObject({
      messageId: ID,
      attachmentId: '2',
      name: 'Offre_76032.pdf',
    });
  });

  it('carries nothing for a risky file: it is asked about first, as for the Download button', () => {
    block([exe]);
    const item = screen.getByRole('listitem');
    expect(item.getAttribute('draggable')).toBeNull();
    expect(dragOf(item)).toEqual({});
  });
});
