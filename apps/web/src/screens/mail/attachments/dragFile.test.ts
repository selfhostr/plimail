import { describe, expect, it } from 'vitest';
import { downloadUrlValue, fillFileDrag } from './dragFile.ts';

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
