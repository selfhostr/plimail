// The badge of the server's attachment scan: what it shows and says for each verdict, and its tooltip.
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ScanBadge, scanLabel } from './ScanBadge.tsx';

describe('ScanBadge', () => {
  it('shows nothing before the scan answers', () => {
    const { container } = render(<ScanBadge scan={undefined} />);
    expect(container.innerHTML).toBe('');
  });

  it('a read, clean file: a quiet check, no control', () => {
    render(<ScanBadge scan={{ part: '2', verdict: 'ok', reasons: [], scanned: true }} />);
    expect(screen.getByRole('img', { name: 'Aucun risque repéré' })).toHaveProperty('dataset.scan', 'ok');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('warn and danger: a mark named by the verdict and the reasons', () => {
    render(
      <>
        <ScanBadge scan={{ part: '2', verdict: 'warn', reasons: ['encryptedArchive'], scanned: true }} />
        <ScanBadge
          scan={{
            part: '3',
            verdict: 'danger',
            reasons: ['dangerousExtension', 'doubleExtension'],
            scanned: true,
          }}
        />
      </>,
    );
    const warn = screen.getByRole('button', {
      name: "À vérifier : Archive chiffrée : son contenu n'a pas pu être analysé",
    });
    expect(warn.dataset.scan).toBe('warn');
    const danger = screen.getByRole('button', {
      name: 'Dangereux : Fichier exécutable, Double extension : le vrai type est caché',
    });
    expect(danger.dataset.scan).toBe('danger');
  });

  it('says when only the name was read, even with nothing found', () => {
    render(<ScanBadge scan={{ part: '5', verdict: 'ok', reasons: [], scanned: false }} />);
    const badge = screen.getByRole('button', {
      name: 'Aucun risque repéré : Contenu non analysé : seul le nom a été vérifié',
    });
    expect(badge.dataset.scanned).toBe('false');
  });

  it('lists the reasons in its tooltip on focus', async () => {
    render(
      <ScanBadge scan={{ part: '2', verdict: 'warn', reasons: ['macros', 'pdfScript'], scanned: false }} />,
    );
    await userEvent.tab();
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toContain('À vérifier');
    expect(tip.textContent).toContain('Document avec macros');
    expect(tip.textContent).toContain('PDF avec du JavaScript ou une action automatique');
    expect(tip.textContent).toContain('Contenu non analysé');
  });

  it('labels every reason of the contract', () => {
    const all = [
      'dangerousExtension',
      'riskyExtension',
      'doubleExtension',
      'hiddenName',
      'typeMismatch',
      'executableContent',
      'macros',
      'encryptedArchive',
      'encryptedDocument',
      'archiveExecutable',
      'pdfScript',
    ] as const;
    const label = scanLabel({ part: '2', verdict: 'warn', reasons: [...all], scanned: true });
    expect(label.split(', ')).toHaveLength(all.length);
    expect(label).not.toContain('undefined');
  });
});
