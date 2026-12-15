import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACHMENT_DRAG_TYPE,
  downloadUrlValue,
  fetchFile,
  fillFileDrag,
  forgetFiles,
  parseAttachmentDrag,
  peekFile,
  prefetchFile,
} from './dragFile.ts';

const URL_ = 'https://mail.example/api/mail/m1/attachments/2';

describe('downloadUrlValue', () => {
  it('is type:name:url, the name kept as it is with spaces and accents', () => {
    expect(downloadUrlValue('application/pdf', 'Offre été 2026.pdf', URL_)).toBe(
      `application/pdf:Offre été 2026.pdf:${URL_}`,
    );
  });
  it('turns the colons, slashes and line breaks of a name into _, so the browser splits in the right places', () => {
    const v = downloadUrlValue('text/plain', 'a: b/c\\d\ne.txt', URL_);
    expect(v).toBe(`text/plain:a_ b_c_d_e.txt:${URL_}`);
    expect(v.split(':').length).toBe(4); // type, name, then `https` and the rest of the URL
  });
  it('drops type parameters and falls back to octet-stream on a type it cannot trust', () => {
    expect(downloadUrlValue('Text/HTML; charset=utf-8', 'a.html', URL_)).toBe(`text/html:a.html:${URL_}`);
    expect(downloadUrlValue('x:y', 'a.bin', URL_)).toBe(`application/octet-stream:a.bin:${URL_}`);
    expect(downloadUrlValue('', '', URL_)).toBe(`application/octet-stream:attachment:${URL_}`);
  });
});

describe('fillFileDrag', () => {
  it('sets DownloadURL, text/uri-list and text/plain with the absolute URL', () => {
    const data: Record<string, string> = {};
    const dt = {
      effectAllowed: 'uninitialized' as DataTransfer['effectAllowed'],
      setData: (k: string, v: string) => {
        data[k] = v;
      },
    };
    fillFileDrag(dt, { type: 'application/pdf', filename: 'a b.pdf' }, '/api/x?y=1', 'https://mail.example');
    expect(data.DownloadURL).toBe('application/pdf:a b.pdf:https://mail.example/api/x?y=1');
    expect(data['text/uri-list']).toBe('https://mail.example/api/x?y=1');
    expect(data['text/plain']).toBe('https://mail.example/api/x?y=1');
    expect(dt.effectAllowed).toBe('copy');
  });
});

describe('fillFileDrag, for a compose window and another web page', () => {
  const file = { type: 'application/pdf', filename: 'a.pdf' };
  const internal = { messageId: 'm1', attachmentId: '2', name: 'a.pdf', size: 3, type: 'application/pdf' };
  it('adds our own type with the tile, and the File when it is there', () => {
    const data: Record<string, string> = {};
    const added: File[] = [];
    const f = new File(['abc'], 'a.pdf', { type: 'application/pdf' });
    const dt = {
      effectAllowed: 'none' as DataTransfer['effectAllowed'],
      setData: (k: string, v: string) => {
        data[k] = v;
      },
      items: { add: (x: File) => added.push(x) },
    };
    fillFileDrag(dt, file, '/x', 'https://m.example', { internal, file: f });
    expect(JSON.parse(data[ATTACHMENT_DRAG_TYPE] ?? '')).toEqual(internal);
    expect(added).toEqual([f]);
  });
  it('keeps the URL forms when the browser refuses the File', () => {
    const data: Record<string, string> = {};
    const dt = {
      effectAllowed: 'none' as DataTransfer['effectAllowed'],
      setData: (k: string, v: string) => {
        data[k] = v;
      },
      items: {
        add: () => {
          throw new Error('no');
        },
      },
    };
    fillFileDrag(dt, file, '/x', 'https://m.example', { file: new File([], 'a.pdf') });
    expect(data.DownloadURL).toBe('application/pdf:a.pdf:https://m.example/x');
  });
});

describe('parseAttachmentDrag', () => {
  const dt = (v: string) => ({ getData: () => v });
  it('reads what a tile carries', () => {
    expect(
      parseAttachmentDrag(dt('{"messageId":"m","attachmentId":"1","name":"n.pdf","size":4,"type":"a/b"}')),
    ).toEqual({ messageId: 'm', attachmentId: '1', name: 'n.pdf', size: 4, type: 'a/b' });
  });
  it('is null for nothing, garbage or a payload without a message', () => {
    expect(parseAttachmentDrag(null)).toBeNull();
    expect(parseAttachmentDrag(dt(''))).toBeNull();
    expect(parseAttachmentDrag(dt('not json'))).toBeNull();
    expect(parseAttachmentDrag(dt('{"name":"x"}'))).toBeNull();
    expect(parseAttachmentDrag(dt('null'))).toBeNull();
  });
});

describe('the prefetch', () => {
  afterEach(() => {
    forgetFiles();
    vi.unstubAllGlobals();
  });
  it('fetches once with the cookie, and the File is there once it is over', async () => {
    const fetchMock = vi.fn(async () => new Response('abc', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    prefetchFile('/api/a/1', { filename: 'a.txt', type: 'text/plain', size: 3 });
    prefetchFile('/api/a/1', { filename: 'a.txt', type: 'text/plain', size: 3 });
    expect(peekFile('/api/a/1')).toBeUndefined();
    const f = await fetchFile('/api/a/1', 'a.txt', 'text/plain');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(/\/api\/a\/1$/), {
      credentials: 'same-origin',
    });
    expect(peekFile('/api/a/1')).toBe(f);
    expect(f.name).toBe('a.txt');
    expect(f.type).toBe('text/plain');
  });
  it('does not prefetch a file too large to hold, and forgets a failed fetch', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    prefetchFile('/api/big', { filename: 'b', type: '', size: 30 * 1024 * 1024 });
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(fetchFile('/api/err', 'e', '')).rejects.toThrow();
    await expect(fetchFile('/api/err', 'e', '')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
