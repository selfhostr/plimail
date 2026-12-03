import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { OptionsButton } from './Options.tsx';
import { tc } from './strings.ts';

describe('OptionsButton', () => {
  it('offers the priority and the read receipt, and reports what is chosen', async () => {
    const onChange = vi.fn();
    const onSign = vi.fn();
    render(
      <OptionsButton
        priority="normal"
        readReceipt={false}
        sign={false}
        onChange={onChange}
        onSign={onSign}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: tc.options }));
    await userEvent.click(await screen.findByRole('button', { name: tc.priorityHigh }));
    expect(onChange).toHaveBeenLastCalledWith({ priority: 'high' });
    await userEvent.click(screen.getByRole('button', { name: tc.readReceipt }));
    expect(onChange).toHaveBeenLastCalledWith({ readReceipt: true });
    await userEvent.click(screen.getByRole('button', { name: 'Signer avec PGP' }));
    expect(onSign).toHaveBeenLastCalledWith(true);
  });
});
