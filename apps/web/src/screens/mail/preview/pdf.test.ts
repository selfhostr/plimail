import { beforeEach, describe, expect, it, vi } from 'vitest';

const destroy = vi.fn(() => Promise.resolve());
let outcome: Promise<unknown>;
vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: outcome, destroy }),
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/worker.mjs' }));

import { openPdf } from './pdf.ts';

describe('openPdf', () => {
  beforeEach(() => destroy.mockClear());

  it('destroys the task of a file pdf.js cannot read, which would keep its worker alive', async () => {
    outcome = Promise.reject(new Error('Invalid PDF structure'));
    await expect(openPdf(new Uint8Array([1, 2, 3]))).rejects.toThrow('Invalid PDF');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('keeps the task of a readable file until its handle is destroyed', async () => {
    outcome = Promise.resolve({ numPages: 1 });
    const handle = await openPdf(new Uint8Array([1]));
    expect(destroy).not.toHaveBeenCalled();
    handle.destroy();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
