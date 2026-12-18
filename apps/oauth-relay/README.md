# Plimail OAuth relay

One fixed redirect URI for the selfhostr Google and Microsoft apps (`https://auth.selfhostr.io/oauth/<provider>/callback`), so an instance can link a mailbox without its own app. The relay forwards the browser to the instance that started the flow. Behaviour and security analysis: `specs/api/oauth.md`, "The selfhostr relay".

- `POST /v1/states {state, provider, origin}`: the instance registers its flow (server to server) before sending the browser to the provider. Held 10 minutes in memory, as a SHA-256 of the state.
- `GET /oauth/<provider>/callback?state&code|error`: finds the state (one use, same provider), `302` to `<origin>/oauth/<provider>/callback` with only `state` and `code` or `error`.
- It never sees a token, a password or the PKCE verifier: the instance exchanges the code itself. Logs carry a 12-character hash of the state, never the code.

Config: [`relay.env.example`](relay.env.example). Image: `docker build --target oauth-relay .`.
