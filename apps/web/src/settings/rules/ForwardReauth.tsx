// The password a new external forward target needs (specs/api/sieve.md#forwarding-to-a-new-address): the
// server answers 403 reauth_required, the user types the account password, the save goes again with it.
import { ApiError } from '@plimail/client';
import { useState } from 'react';
import { Field, FormDialog } from '../kit/Kit.tsx';
import { rt } from './strings.ts';

/** The server wants the password for a new forward target (or the one sent was wrong). */
export function needsReauth(err: unknown): 'reauth_required' | 'wrong_password' | null {
  if (!(err instanceof ApiError) || err.status !== 403) return null;
  return err.code === 'reauth_required' || err.code === 'wrong_password' ? err.code : null;
}

export function ForwardReauthDialog({
  wrong,
  pending = false,
  onSubmit,
  onCancel,
}: {
  wrong: boolean;
  pending?: boolean;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  // React events bubble through portals: keep this form's submit away from a form dialog around it
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: stops a bubbling submit, no interaction of its own
    <div onSubmit={(e) => e.stopPropagation()}>
      <FormDialog
        open
        title={rt.reauth.title}
        intro={rt.reauth.body}
        submitLabel={rt.reauth.confirm}
        pending={pending}
        canSubmit={password !== ''}
        error={wrong ? rt.reauth.wrong : null}
        onSubmit={() => password && onSubmit(password)}
        onClose={onCancel}
      >
        <Field
          label={rt.reauth.password}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
          autoFocus
        />
      </FormDialog>
    </div>
  );
}
