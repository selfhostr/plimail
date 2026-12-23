# e2e/rooms

Real-call tests of the voice rooms, with Chromium (fake microphone, a screen picked without a prompt). Not part of
`pnpm test`: run by hand. Operator guide: `docs/voice-rooms.md`.

| Project          | Needs                                                       | What it proves                                                                                                                                                                                              |
| ---------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lk`             | the lab LiveKit                                             | 3 browser contexts hear each other (bytes, audio energy and level from `getStats`), a screen share is received and decoded, a removed person is out, tokens without rights are refused, webhooks are signed |
| `lk-udp-blocked` | the lab LiveKit, UDP dropped                                | the same scenario with the media over TCP (selected ICE pair is `tcp`)                                                                                                                                      |
| `plimail`        | the API and the web with `LIVEKIT_*` set to the lab LiveKit | the same scenario from the UI of three members of one organisation, plus the access rules of the API                                                                                                        |

## LiveKit alone, on the build VM

```bash
~/plimail-runs/heavy e2e/rooms/run-lab.sh     # from the repository root
```

It starts `lab/livekit/compose.yml` (project `pli-rooms-lk`, host ports 27880 to 27882, throwaway keys), runs the
suite in the Playwright image on its network (`lk`, then `lk-udp-blocked` after an `iptables` rule drops outgoing UDP),
prints the measured bit rates and deletes the containers. `pnpm lab:up` never starts it.

## Through Plimail

1. Start LiveKit with the webhook pointing at the API:
   `LK_WEBHOOK_URL=http://<api host>:<port>/api/chat/rooms/livekit-webhook docker compose -f lab/livekit/compose.yml up -d`.
2. Start the API with `LIVEKIT_URL=http://<livekit>:7880`, `LIVEKIT_PUBLIC_URL=ws://<livekit>:7880` (reachable by
   the browser), `LIVEKIT_API_KEY=labkey`, `LIVEKIT_API_SECRET=lab-secret-0123456789-abcdefghijklmnop`, on a lab
   database; serve the web build.
3. `PLIMAIL_URL=http://<host>:<port> ROOMS_INSECURE_ORIGINS=http://<host>:<port> LK_HTTP_URL=http://<livekit>:7880
   pnpm --filter @plimail/e2e-rooms test:plimail`. The first run on an empty database registers the instance admin
   (`PLIMAIL_ADMIN_USER`, `PLIMAIL_ADMIN_PASSWORD`); each run makes its own organisation and users.

`ROOMS_INSECURE_ORIGINS` makes Chromium treat a plain-http Plimail as a secure context, which the microphone needs.

`e2e/rooms/run-stack.sh noise.spec.ts` and `ring.spec.ts` play a recording as the microphone (PCM WAV, given with
`ROOMS_NOISE_WAV` or `ROOMS_RING_WAV`): the first compares what the others receive with the noise reduction on and off,
the second the ring of who speaks with the sound.
