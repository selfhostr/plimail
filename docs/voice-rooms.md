# Voice rooms: running the LiveKit server

Voice rooms of the team chat (specs/api/chat-rooms.md) send audio and screens through a
[LiveKit](https://github.com/livekit/livekit) server (Apache-2.0) that you run next to Plimail. Plimail itself carries
no media. Without the four `LIVEKIT_*` variables the feature is off and nothing else changes.

## Start it

`docker-compose.example.yml` holds a `livekit` service in the opt-in profile `rooms`. The image is pinned to
`livekit/livekit-server:v1.14.1` and its digest. Put this in `.env` (the same file the Plimail service reads):

```
LIVEKIT_URL=http://livekit:7880           # what the API calls, inside the compose network
LIVEKIT_PUBLIC_URL=wss://rtc.example.com  # what browsers connect to
LIVEKIT_API_KEY=plimail                   # any name
LIVEKIT_API_SECRET=<32 or more random characters>   # openssl rand -base64 36
LIVEKIT_NODE_IP=                          # see "Behind NAT"; empty: detected
```

then `docker compose -f docker-compose.example.yml --profile rooms up -d`. The key and secret reach LiveKit only through
its environment (`LIVEKIT_KEYS`, `LIVEKIT_CONFIG`): no file of the repository holds them. Single node, so no Redis.

What the built-in config sets, and why:

| Setting                  | Value                                                | Why                                                                                |
| ------------------------ | ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `rtc.udp_port`           | 7882                                                 | one UDP port for every call (mux), so one firewall rule instead of a range         |
| `rtc.tcp_port`           | 7881                                                 | ICE over TCP, for networks that block UDP                                          |
| `room.auto_create`       | true                                                 | a room exists only when someone with a valid token enters it; the API creates none |
| `room.empty_timeout`     | 60 s                                                 | an empty room is closed one minute after it was created or emptied                 |
| `room.departure_timeout` | 20 s                                                 | a room is closed 20 s after its last person left                                   |
| `room.max_participants`  | 50                                                   | same ceiling as the API (`CHAT_ROOM_LIMIT_MAX`)                                    |
| `webhook.urls`           | `http://plimail:3000/api/chat/rooms/livekit-webhook` | the API learns who came and left; it checks the signature                          |
| `token_revocation`       | enabled                                              | a person removed from a room cannot come back on an older token (see "Privacy")    |
| `turn.enabled`           | false                                                | see below                                                                          |

Signalling (`7880`) is bound to `127.0.0.1`: only the reverse proxy reaches it.

## DNS and the reverse proxy

Pick a name for the signalling address, for example `rtc.example.com`, an `A` record (and `AAAA` if the host has public
IPv6 and the media ports are open on it) to the host. It needs a certificate, since browsers refuse `ws://` from an
`https://` page. `LIVEKIT_PUBLIC_URL` is `wss://rtc.example.com`. The proxy must pass WebSocket upgrades and keep them
open for hours.

The WebSocket address carries the join token in its query string (`?access_token=...`). A token is good for one
minute and only for one room, but do not keep it: **the proxy must not log the query string.**

Caddy logs nothing for a site unless you add a `log` directive. If you have one (or a global `log` and `servers {
log_credentials }`), keep the URI without its query:

```
rtc.example.com {
	log {
		output file /var/log/caddy/rtc.log
		format filter {
			request>uri query {
				delete access_token
			}
			wrap json
		}
	}
	reverse_proxy 127.0.0.1:7880
}
```

(Without any `log` directive nothing is written, which is the simplest.)

nginx (certificate from your usual tool):

```
server {
    listen 443 ssl;
    http2 on;
    server_name rtc.example.com;
    ssl_certificate     /etc/letsencrypt/live/rtc.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/rtc.example.com/privkey.pem;
    # `$request` and `$request_uri` hold the token: no access log for this name (the default log of the http block
    # would write it), or a log_format that uses `$uri` (no query) in its place.
    access_log off;
    location / {
        proxy_pass http://127.0.0.1:7880;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
```

Only the signalling goes through the proxy. The media does not: a proxy cannot carry it.

## Privacy

- Calls are encrypted in transit (DTLS-SRTP between each browser and the LiveKit server, TLS for the signalling). They
  are **not end-to-end encrypted**: the LiveKit server, so whoever runs it, handles the media in clear to forward it. Run
  it on a host you trust; Plimail itself never sees the media.
- A call belongs to the session that asked for it. Logging out, locking the screen, a session that expires or is
  revoked, a password change or reset, or a revoked device ends the call at once; another session of the same person
  keeps its own. The token carries only an opaque keyed hash of the session, never its id.
- `token_revocation` (LiveKit v1.14.1, on in the example compose): when Plimail removes someone from a room, LiveKit
  also refuses the tokens it had handed out to that person for that room, older than the leeway of one minute. A person
  removed for access they still have (a manager's plain removal, a move to another room) takes a new token and comes
  back at once: a token made after the removal is never refused. Plimail's own check on each arrival stays in force,
  it is what removes someone whose access went away.

## Ports to open

| Port               | Protocol | Public         | For                                                     |
| ------------------ | -------- | -------------- | ------------------------------------------------------- |
| 443                | TCP      | yes            | the signalling, through your proxy (and Plimail itself) |
| 7882               | UDP      | yes            | audio and video, the normal path                        |
| 7881               | TCP      | yes            | the same media over TCP, the fallback                   |
| 7880               | TCP      | no (127.0.0.1) | signalling behind the proxy                             |
| 3478 UDP, 5349 TCP |          | optional       | embedded TURN, see below                                |

Open 7882/udp and 7881/tcp on the host firewall and, for a host behind a router, forward both to it.

## Behind NAT

LiveKit must tell browsers the public address of the media ports. With `use_external_ip: true` (set) it asks public
STUN servers at start and logs `found external IP via STUN`. That needs outbound UDP at start and a host with one public
address. If the host is behind a router or the detected address is wrong, set `LIVEKIT_NODE_IP=<public IPv4>` in `.env`
and forward `7882/udp` and `7881/tcp` to the host without changing the port numbers (the same number inside and
outside). A host whose public address changes needs a fixed one, or a small script that updates `.env` and restarts.

## Embedded TURN (optional)

Some networks (company firewalls, some hotels) allow only TCP 443 out. ICE over TCP on 7881 helps when that port is
reachable, which those networks often also block. TURN over TLS on 443 passes almost all of them. LiveKit has a TURN
server inside; turn it on only if you need it:

```
turn:
  enabled: true
  domain: turn.example.com     # its own DNS name, with a certificate
  tls_port: 5349               # or 443 when nothing else listens on it on that address
  udp_port: 3478
  cert_file: /certs/fullchain.pem
  key_file: /certs/privkey.pem
```

Edit the `LIVEKIT_CONFIG` block of the compose file, mount the certificate read-only, publish the ports. TLS on 443
needs an address of its own (the reverse proxy already uses 443 on the main one): a second public IP or a separate
host. This is not tested in the lab: the lab proves the UDP and the TCP paths only.

## Does it work: a check list

1. `docker compose --profile rooms logs livekit` shows `starting LiveKit server` and, behind NAT, the right IP (`nodeIP`
   or `found external IP via STUN`).
2. `curl -s https://rtc.example.com/` answers `OK`.
3. From outside the network: `nc -zv <host> 7881` (TCP) works. UDP cannot be proved with `nc`: use the next step.
4. In Plimail, with two accounts of one organisation on two networks (one of them on a phone): both enter a room, each
   hears the other, one shares a screen. The browser page `chrome://webrtc-internals` shows the selected candidate pair:
   `udp` is the normal path.
5. `docker compose logs plimail` shows no `401` on `/api/chat/rooms/livekit-webhook`: a 401 means the key or secret of
   the two services differ. In the web, who is in a room appears for the other members within a few seconds.
6. Take a person out as a room manager: their page says so and they leave the room.

## Limits

- A person on a network that drops UDP uses the TCP port 7881: it works (it is tested here with UDP blocked), at a
  higher delay and with more choppy audio when the network loses packets, because TCP waits for retransmission. A
  network that also blocks 7881 needs the TURN option above.
- One node. If it restarts, calls drop and clients reconnect on their own; there is no failover.
- A room holds 50 people at most, and a screen is received by every listener at the quality the sender gives: very large
  rooms with several screens are not the target of this setup.
- Every person receives each other microphone, so downstream bandwidth grows with the square of the speakers; see below.
- Browsers need the page in a secure context (HTTPS) to open the microphone, the camera and the screen. The Plimail header
  `Permissions-Policy` already allows them for its own origin.

## Noise reduction and echo

In the browser, each person's microphone goes through RNNoise and a voice gate before it is sent, on the speaker's side;
nothing goes to a third party. While nobody speaks, nothing is sent: keys, clicks, rustling. While someone speaks, those
noises are taken down under the voice. It is on by default; the switch is in the room, under "Devices" (turn it off to
play music or an instrument, which the gate takes for noise).

RNNoise takes some breaths for a voice. So the gate opens only if the sound also has one sign of a voice: RNNoise left it
as it is (it takes 8 to 25 dB off a breath), it has a pitch, or it is mostly over 4 kHz ("s", a whisper). Nothing is
judged again once the gate is open, so no sound inside a word is cut. What still goes through: breath right after a word
(the gate stays open 0.3 s) or under a voice, taken down but not away, and a sigh or a cough with a voice in it.

The ring of who speaks comes from the sound: for oneself the gate (lit means "the others hear me"), for the others the
level of what this browser plays, before the volume chosen for them. Where the browser cannot measure it, LiveKit's own
list of speakers is used, which is later.

- It adds about 60 ms of delay and 5 to 10 % of one CPU core, and a file of about 3 MB, fetched once when a room is
  joined.
- It needs `'wasm-unsafe-eval'` in the `script-src` of the page, which Plimail sends when LiveKit is configured: a
  reverse proxy that sets its own `Content-Security-Policy` must allow it too. Without it the microphone works and the
  person is told that the noise reduction does not.
- A shared screen can carry the sound of the computer, voices of the call included. Plimail takes the page's own sound
  out of it where the browser can (`restrictOwnAudio`, recent Chrome and Edge); elsewhere only a shared tab gives its
  sound.

## What it costs

LiveKit forwards packets (an SFU): it does not mix nor transcode, so the cost is network first and CPU second. The
numbers below are **estimates** to size a host, from the defaults of livekit-client and the measures of the lab test
(`e2e/rooms`, which prints the rates it sees), not a benchmark. LiveKit publishes its own load figures at
https://docs.livekit.io/transport/self-hosting/benchmark/ : use them for large sizes.

- One speaker sends one Opus stream. Measured in the lab with the browser's fake microphone (a steady tone, so no
  silence saved by DTX): about 70 to 80 kbit/s received per microphone, headers and the redundancy of the default RED
  encoding included. Each other person receives it: with N people, the server sends at most N x (N - 1) streams.
  10 people all speaking at once: 90 streams, about 7 Mbit/s out. The usual case (one or two speak, the others are
  silent and send nothing) is a small fraction of that.
- One camera (720p, up to 30 images a second) sends up to about 2 Mbit/s, in several sizes; each viewer receives the
  size its tile needs, and nothing while the tile is out of sight. A dozen cameras in one room is a real load: count
  1 to 2 Mbit/s of uplink of the server per camera and per viewer who shows it large (an estimate, not a measure).
- One 1080p screen: the lab measured only 90 to 250 kbit/s, but its screen is a still desktop, so that is the floor.
  For moving content, livekit-client's own 1080p presets are about 3 Mbit/s at 15 fps and 5 Mbit/s at 30 fps (an
  estimate from its source, not measured here), and the server sends a copy to each viewer. 1 sharer and 9 viewers:
  about 3 Mbit/s in, 27 Mbit/s out. This is the figure that sizes the uplink, far above the audio.
- CPU (not measured here; a guess from how an SFU works): forwarding an audio stream is a few hundredths of a core per hundred streams; a 1080p screen costs about as
  much as a hundred audio streams to forward. A 2 vCPU host handles an organisation of a few tens of people with
  rooms of 5 to 10 and a few screens. Memory stays under a few hundred MB.
