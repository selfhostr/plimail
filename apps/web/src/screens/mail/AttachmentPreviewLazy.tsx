import { Suspense, useState } from 'react';
import { lazy } from '../../app/lazyFile.tsx';
import type { FileSource } from './AttachmentPreview.tsx';
import type { Attachment } from './attachmentFiles.ts';

const Preview = lazy(() => import('./AttachmentPreview.tsx').then((m) => ({ default: m.AttachmentPreview })));

/**
 * The preview dialog, loaded the first time an attachment is opened. Once loaded it stays mounted, so the
 * dialog still leaves with its exit motion.
 */
export function AttachmentPreview(props: {
  messageId: string;
  attachment: Attachment | null;
  onClose: () => void;
  source?: FileSource | undefined;
}) {
  const [used, setUsed] = useState(false);
  if (props.attachment && !used) setUsed(true);
  if (!used) return null;
  return (
    <Suspense fallback={null}>
      <Preview {...props} />
    </Suspense>
  );
}
