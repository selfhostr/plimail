import { existsSync } from 'node:fs';
import { RENDER_BODY_FONT_PATH } from '@plimail/contract';
import { describe, expect, it, vi } from 'vitest';
import { FONT_PATH, fontFile, renderBodyFont } from './renderBodyFont.ts';

describe('renderBodyFont', () => {
  it('ships the font the render route asks for, at its path', () => {
    expect(FONT_PATH).toBe(RENDER_BODY_FONT_PATH);
    expect(existsSync(fontFile())).toBe(true);
    const emitFile = vi.fn();
    const hook = renderBodyFont().generateBundle as unknown as (this: unknown) => void;
    hook.call({ emitFile });
    expect(emitFile).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'asset', fileName: RENDER_BODY_FONT_PATH.slice(1) }),
    );
    const [asset] = emitFile.mock.calls[0] ?? [];
    expect((asset as { source: Uint8Array }).source.byteLength).toBeGreaterThan(10_000);
  });
});
