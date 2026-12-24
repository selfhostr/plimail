import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { OptionsButton } from './Options.tsx';
import { tc } from './strings.ts';

function renderOptions(over: Partial<Parameters<typeof OptionsButton>[0]> = {}) {
  const props = {
    priority: 'normal' as const,
    readReceipt: false,
    sign: false,
    encrypt: false,
    cannotEncrypt: null,
    onChange: vi.fn(),
    onSign: vi.fn(),
    onEncrypt: vi.fn(),
    onTemplate: vi.fn(),
    ...over,
  };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <OptionsButton {...props} />
    </QueryClientProvider>,
  );
  return props;
}

async function openOptions() {
  await userEvent.click(screen.getByRole('button', { name: tc.options }));
  return screen.findByRole('dialog', { name: tc.options });
}

describe('« … » of the foot', () => {
  it('offers the priority and the read receipt, and reports what is chosen', async () => {
    const { onChange, onSign } = renderOptions();
    const dialog = await openOptions();
    await userEvent.click(within(dialog).getByRole('button', { name: tc.priorityHigh }));
    expect(onChange).toHaveBeenLastCalledWith({ priority: 'high' });
    await userEvent.click(within(dialog).getByRole('button', { name: tc.readReceipt }));
    expect(onChange).toHaveBeenLastCalledWith({ readReceipt: true });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Signer avec PGP' }));
    expect(onSign).toHaveBeenLastCalledWith(true);
  });

  it('puts encrypting first, and turns it on when it can', async () => {
    const { onEncrypt } = renderOptions();
    const dialog = await openOptions();
    const lock = within(dialog).getByRole('button', { name: tc.encrypt });
    expect(within(dialog).getAllByRole('button')[0]).toBe(lock);
    await userEvent.click(lock);
    expect(onEncrypt).toHaveBeenLastCalledWith(true);
  });

  it('cannot turn encrypting on while a recipient has no key, and writes why', async () => {
    const { onEncrypt } = renderOptions({ cannotEncrypt: 'Pas de clé publique pour bob@example.net.' });
    const dialog = await openOptions();
    const lock = within(dialog).getByRole('button', { name: tc.encrypt });
    expect(lock.getAttribute('aria-disabled')).toBe('true');
    const why = document.getElementById(lock.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe('Pas de clé publique pour bob@example.net.');
    await userEvent.click(lock);
    expect(onEncrypt).not.toHaveBeenCalled();
  });

  it('turns encrypting off even when a recipient without a key was added since', async () => {
    const { onEncrypt } = renderOptions({ encrypt: true, cannotEncrypt: 'Pas de clé publique.' });
    const dialog = await openOptions();
    const lock = within(dialog).getByRole('button', { name: tc.encrypt });
    expect(lock.getAttribute('aria-pressed')).toBe('true');
    expect(lock.getAttribute('aria-disabled')).toBeNull();
    await userEvent.click(lock);
    expect(onEncrypt).toHaveBeenLastCalledWith(false);
  });

  it('says, once and calmly, that the subject stays readable when encrypting is on', async () => {
    renderOptions({ encrypt: true });
    const dialog = await openOptions();
    expect(within(dialog).getAllByText(/L’objet reste lisible par tous/)).toHaveLength(1);
  });

  it('shows that something is set on the button itself', () => {
    renderOptions({ encrypt: true });
    expect(screen.getByRole('button', { name: tc.options }).hasAttribute('data-active')).toBe(true);
  });
});
