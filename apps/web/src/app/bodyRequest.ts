// How the web client asks for a message body. The reading frame, the query cache and the offline copy all ask
// for the images as URLs (`inlineImages=url`): one URL per image for every mail of the user, so a picture is
// fetched once and the page and the JSON stay small. They must ask the same way under the same key, or the
// cache is split and a mail is fetched twice (bodyRequest.test.ts).
//
// What needs the real picture inside the HTML (a draft opened again, which is saved and sent as it stands) does
// not use this: `bodyFullKey`, no `inlineImages`. An `/api/mail/inline/` address in a mail that leaves would be
// a broken image for its recipient. It asks for `remoteImages=1`, the only answer that still names the remote
// pictures, and loads none of them for that (savedDraft.ts).

/** The query every reading-side request for a body or its page carries. */
export const INLINE_IMAGES = { inlineImages: 'url' } as const;

/** The reading side's body of a message: the reading pane, its prefetch, the offline copy, a reply's text. */
export const bodyKey = (id: string) => ['mail.getBody', { id }] as const;

/** The body with its pictures inside the HTML. Not kept offline (not in `KEPT`), not shared with `bodyKey`. */
export const bodyFullKey = (id: string) => ['mail.getBodyFull', { id }] as const;

/** An address the server gives to an inline image (`/api/mail/inline/<hash>?s=<signature>`). */
export const INLINE_IMAGE_PATH = /\/api\/mail\/inline\/[\w-]+/;
