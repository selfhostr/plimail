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
4. The domain is reduced to its **registrable domain** (below). A domain that is itself a public suffix
   (`co.uk`, `foo.kawasaki.jp`): `404`, empty, nothing fetched.
5. The icon of the registrable domain (below). Found: `200` with the bytes, `Content-Type` the type sniffed from the bytes,
   `Content-Length`, `Cache-Control: private, max-age=604800`, `X-Content-Type-Options: nosniff`,
   `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`,
   `Referrer-Policy: no-referrer`. Not found, or a failure of any kind: `404`, empty. Never a 5xx for an
   upstream failure.

**Only the registrable domain is fetched, never the sender's host.** The domain is reduced to its
registrable domain (public suffix plus one label, "eTLD+1") before the cache and before any fetch:
`victim42.track.evil.com` -> `evil.com`, `mail.shop.co.uk` -> `shop.co.uk`. Why: the sender writes the
From domain. With a per-recipient host (`victim42.track.evil.com`), a fetch of that exact host would tell
the sender when the user's message list was shown, a read receipt the user never agreed to. Reduced, every
recipient's request for any host under `evil.com` is the same request to `evil.com`, and it is cached for
all users (7 days for an image, 6 hours for a miss), so the sender learns at most that some user of this
instance saw some message of theirs, once per cache period. Remaining limit: a sender who registers one
registrable domain per recipient still gets a receipt; that costs a domain per target.

The suffixes are the ICANN section of the Public Suffix List (MPL-2.0, `apps/api/src/mail/publicSuffixList.ts`,
no dependency), applied with the list's algorithm: the longest matching rule wins, an exception rule
(`!city.kawasaki.jp`) beats a wildcard (`*.kawasaki.jp`), an unlisted TLD is a one-label suffix, IDN rules
are compared in their ASCII form. The PRIVATE section is left out on purpose: with it, `victim42.github.io`
would be a registrable domain of its own, a free per-recipient host; without it, it is `github.io`. There is
no walk from one domain to another: the registrable domain is the only one ever fetched.

**Resolving the registrable domain.** Every request goes through the outbound guard (`mail/outbound.ts`) in its
lenient mode: public addresses only on every hop (redirects re-checked, at most 5, to any public host), socket
pinned to the checked address, plain http and an invalid TLS certificate accepted, no cookie, no referrer.
Each fetch must answer within 4 s and end within 5 s; one domain has 15 s in all. For the domain, then for
`www.<domain>`, over https, and over plain http only when no request on https got an HTTP answer at all,
sharpest first (the first icon kept wins):

1. the home page `/` (`text/html` or XHTML only, first 512 KiB read); when its name does not resolve, nothing
   else is asked on that host;
2. up to 2 Apple touch icons it declares (`rel` holding `apple-touch-icon` or `apple-touch-icon-precomposed`),
   largest declared size first (no `sizes` counts as Apple's 180 px);
3. `/apple-touch-icon.png`;
4. up to 3 of its `<link>` icons (`rel` holding `icon`) and of the icons of the web app manifest it links
   (`<link rel="manifest">`, first 64 KiB, read only at this step, `monochrome`-only left out), merged and
   ordered by declared size: largest first up to 256 px, then `any`, then larger ones smallest first, then
   icons with no `sizes` (page links before manifest icons at equal rank);
5. `/favicon.ico`, last resort.

The declared size of a `sizes` value is its largest `WxH` entry, by the smaller side (`16x16 32x32 128x128`
is 128; `any` is unbounded). An icon declared smaller than 64 px is not asked. `data:` URLs, `mask-icon` and
SVG (by `type` or `.svg` extension) are left out.

A URL already asked in the resolution, or already reached by a redirect, is not asked again (`revolut.com`
redirecting to `www.revolut.com` costs one round, not two).

An icon is kept when the answer is `200`, the declared type does not mention SVG, the body is at most
512 KiB, its first bytes are PNG, ICO, JPEG, GIF or WebP, and **its smaller side, read from the image header,
is at least 64 px** (`apps/api/src/mail/imageSize.ts`: PNG IHDR, GIF screen, JPEG SOF, WebP VP8/VP8L/VP8X,
ICO largest directory entry; an ICO served as PNG is measured as that PNG). An icon below 64 px, one whose
header announces a side over 2048 px (a tiny file can claim 60000 x 60000, and a phone would decode it), or whose header gives no
size, is refused whatever its `sizes` said: a blurry 16 px favicon is worse than the
sender's initial, which the clients show on a `404`. The declared type is otherwise ignored (many
servers send `favicon.ico` as `application/octet-stream`; an HTML "soft 404" is refused by the sniff). An ICO
is served as the PNG of its best entry (largest, then deepest color, that fits in 100 KiB): an embedded PNG
entry as is, a bitmap entry redrawn (`mail/faviconIco.ts`, with `pngjs`); the iPhone app would otherwise show
the first entry, often 16 px. An ICO this does not read is served as fetched. Whatever is served is at most
100 KiB; CSP, `nosniff` and the sniffed type make it inert. SVG is never fetched nor served, even
when it is the only sharp icon: the iPhone app cannot decode it, serving it to the web only would make the
platforms differ, and rasterizing it safely would take a new dependency.

A miss is **transient** after a timeout, a network error other than an unknown name, an upstream `429` or
5xx; otherwise (unknown name, refused address, 4xx, no usable image) it is **not found**. The `404` carries
`X-Favicon-Miss: transient` or `X-Favicon-Miss: not-found`: the iPhone app asks a transient miss again later
in the session, and remembers a definitive one.

**Cache.** In memory, shared by every user (a domain's icon is public), keyed by registrable domain: image 7 days, not
found 6 hours, transient 5 minutes; at most 5000 domains and 16 MiB of images, oldest first out. One
resolution per domain runs at a time (concurrent requests share it), and at most 4 cache misses per user
are fetched at once. A restart empties the cache. An image entry
whose smaller side is under 64 px (cached before the minimum existed) is dropped on read and fetched again.
Clients keep an image for up to 7 days (`max-age`), so a low-resolution icon a browser already cached
before the minimum may still show until it expires. Being shared, a hit must not answer faster than a miss
would: the first time a user reads an entry they did not fetch, the answer waits as long as the fetch took
(capped at the 15 s budget), else a user could probe a domain and learn that another user had mail from it.
Each entry remembers up to 256 readers; past that every other reader waits.

**Front.** The new frontend asks it as an `<img src>` for the sender's domain, except the big personal
mail providers (gmail.com and co.), and does not ask again in the session for a domain that failed. The old
frontend asked it (`utils/senderAvatar.js` l. 30) only with the preference on, after the contact photo and
Gravatar candidates.

**Differences from the old backend, on purpose.** The old backend asked a third-party service
(`twenty-icons.com/<domain>/64`, PNG only, square, at most 64 px and 64 KiB) and kept results in Redis. That
sent every correspondent's domain to a third party; the new backend asks the domain itself, accepts the
raster types above, and caches in memory. An operator can opt in to an icon service as the last fallback
(`PLIMAIL_FAVICON_PROVIDER`, an `https://` URL such as `https://twenty-icons.com`); it is off by default. The old answer was `Cache-Control: private, no-store` even for
the image; the image is now cacheable for 7 days by the browser. Reserved names are refused with `400`
instead of being looked up. The old backend asked for the exact domain and walked up one label at a time on
a miss (with a short list of multi-label suffixes); the new one asks for the registrable domain only, so
there is no walk.

Source: `backend/src/routes/senderFavicons.js` l. 7-47 (preference, 400, rate limit 300/min, 429 with
`Retry-After`, empty 404, `image/png`); `backend/src/services/senderFavicon.js` l. 7-41 (limits, TTLs,
normalization), l. 77-86 (parent walk, replaced here by the registrable domain), l. 122-149 (definitive vs
transient misses); `frontend/src/utils/senderAvatar.js` l. 1-31.
