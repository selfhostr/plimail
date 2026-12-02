# Sender favicons API

The small icon of a sender's domain, shown as the avatar of a message in the list. Mounted at
`/api/sender-favicons`. Contract: `packages/contract/src/api/sender-favicons.ts`. Code:
`apps/api/src/routes/senderFavicons.ts` and `apps/api/src/mail/senderFavicon.ts`.

## senderFavicons.get

`GET /api/sender-favicons/:domain`. Session (`401 { "error": "Not authenticated" }` otherwise).

Not JSON: an image, or an empty body. Every answer but the image carries `Cache-Control: private, no-store`.

Checks, in this order (as the old backend):

1. The user's preference `senderFavicons` is `false`: `404`, empty. Absent or `true` means on.
2. `domain` (path parameter, URL-decoded) is normalized: trimmed, one trailing dot dropped, converted to
   ASCII (IDNA, `domainToASCII`), lowercased. Refused with `400`, empty, when it holds `@ / : \ ? # % [ ]` or
   a space (so no address, port, path or IPv6 literal), is an IP address, has a single label, more than 10
   labels or more than 253 characters, a label that is not a host label (`[a-z0-9]`, inner `-`, at most 63),
   a numeric last label (`127.1`, `0x7f.1`), or a reserved last label (`localhost`, `local`, `localdomain`,
   `internal`, `intranet`, `lan`, `home`, `corp`, `invalid`, `test`, `example`, `onion`, `arpa`; and
   `home.arpa`).
3. Rate limit, per user: 300 requests a minute (cache hits count). Past it: `429`, empty, with
   `Retry-After` in seconds.
4. The icon (below). Found: `200` with the bytes, `Content-Type` the type sniffed from the bytes,
   `Content-Length`, `Cache-Control: private, max-age=604800`, `X-Content-Type-Options: nosniff`,
   `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`,
   `Referrer-Policy: no-referrer`. Not found, or a failure of any kind: `404`, empty. Never a 5xx for an
   upstream failure.

**Resolving a domain.** Every request goes through the outbound guard (`mail/outbound.ts`): https only,
public addresses only on every hop (redirects re-checked, at most 5), socket pinned to the checked address,
no cookie, no referrer. Each fetch must answer within 4 s and end within 5 s; one requested domain, parents
included, has 12 s in all. For the domain:

- `https://<domain>/favicon.ico`;
- unless the name does not resolve: the home page `https://<domain>/` (`text/html` or XHTML only, first
  128 KiB read), and up to 3 of its `<link>` icons: `rel` holding `icon` (by `sizes` closest to 32 px,
  unknown size in between, `any` late), then `apple-touch-icon`; `data:`, non-https URLs and SVG (by `type`
  or `.svg` extension) are left out.

An icon is kept when the answer is `200`, the declared type does not mention SVG, the body is at most
100 KiB, and its first bytes are PNG, ICO, JPEG, GIF or WebP. The declared type is otherwise ignored (many
servers send `favicon.ico` as `application/octet-stream`; an HTML "soft 404" is refused by the sniff). The
bytes are served as fetched, not re-encoded (no image library in the workspace); CSP, `nosniff` and the
sniffed type make them inert.

A miss is **transient** after a timeout, a network error other than an unknown name, an upstream `429` or
5xx; otherwise it is **not found**. After a not-found, the parent domain is tried (one label less, two
labels at least, never a listed multi-label public suffix such as `co.uk`): `news.shop.example.com` ->
`shop.example.com` -> `example.com`. A parent image answers for the child; a transient parent makes the child
transient.

**Cache.** In memory, shared by every user (a domain's icon is public), per domain: image 7 days, not
found 6 hours, transient 5 minutes; at most 5000 domains and 16 MiB of images, oldest first out. One
resolution per domain runs at a time (concurrent requests share it), and at most 4 cache misses per user
are fetched at once. A restart empties the cache.

**Front.** The new frontend asks it as an `<img src>` for the sender's domain, except the big personal
mail providers (gmail.com and co.), and does not ask again in the session for a domain that failed. The old
frontend asked it (`utils/senderAvatar.js` l. 30) only with the preference on, after the contact photo and
Gravatar candidates.

**Differences from the old backend, on purpose.** The old backend asked a third-party service
(`twenty-icons.com/<domain>/64`, PNG only, square, at most 64 px and 64 KiB) and kept results in Redis. That
sent every correspondent's domain to a third party; the new backend asks the domain itself, accepts the
raster types above, and caches in memory. The old answer was `Cache-Control: private, no-store` even for
the image; the image is now cacheable for 7 days by the browser. Reserved names are refused with `400`
instead of being looked up.

Source: `backend/src/routes/senderFavicons.js` l. 7-47 (preference, 400, rate limit 300/min, 429 with
`Retry-After`, empty 404, `image/png`); `backend/src/services/senderFavicon.js` l. 7-41 (limits, TTLs,
normalization), l. 77-86 (parent walk and public suffixes), l. 122-149 (definitive vs transient misses),
l. 185-197 (parent outcome); `frontend/src/utils/senderAvatar.js` l. 1-31.
