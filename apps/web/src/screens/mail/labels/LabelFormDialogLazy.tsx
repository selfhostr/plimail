import { type ComponentProps, Suspense } from 'react';
import { lazy } from '../../../app/lazyFile.tsx';
import type { LabelFormDialog as Dialog } from '../../../settings/labels/LabelFormDialog.tsx';

const Form = lazy(() =>
  import('../../../settings/labels/LabelFormDialog.tsx').then((m) => ({ default: m.LabelFormDialog })),
);

/** The « Nouvelle étiquette » dialog of the mail menus, loaded when first opened: it brings the settings kit. */
export function LabelFormDialog(props: ComponentProps<typeof Dialog>) {
  return (
    <Suspense fallback={null}>
      <Form {...props} />
    </Suspense>
  );
}
