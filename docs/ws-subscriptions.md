# Authenticated status subscriptions (PACT-085 / #436)

Contract for `GET /ws?token=<jwt>`.

## Authentication

- Token: HS256 JWT signed with `PACTUM_WS_TOKEN_SECRET` (minimum 32 chars).
  Missing or short secret fails closed (`AUTH_NOT_CONFIGURED`).
- Claims:
  - `sub`: Stellar public key (`G...`, 56 chars)
  - `pacts`: non-empty array (max 100) of pact/commitment ids the account may observe
  - `exp`: expiry in unix seconds
  - `iat` (optional), `jti` (optional, stable session id used for reconnect)
- Tokens arrive in the query string or are rejected with a `1008` close and an
  `UNAUTHORIZED` error frame. Tokens and claims are never logged.

## Client frames

- `{"type":"subscribe","pacts":["1","2"]}` — subscribes to a subset of the
  token's `pacts` scope. All-or-nothing: one out-of-scope id returns
  `FORBIDDEN` and changes no state.
- `{"type":"subscribe","pacts":["1"],"since":42}` — reconnect/resume.
  Replays retained events with `sequence > 42` for the requested pacts, then
  reports `reconnected` with the new cursor.
- `{"type":"ping"}` — liveness probe; returns a `status` frame.

Malformed JSON, wrong types, out-of-range cursor values and unknown message
types return an `error` frame and never mutate subscription state.

## Server frames

- `status` states: `connected`, `subscribed`, `reconnecting`, `reconnected`,
  `stale`. `reason` is `CURSOR_EXPIRED` or `HEARTBEAT_TIMEOUT` when relevant.
- `subscribed`: confirms authorized pact scope and cursor.
- `error` codes: `UNAUTHORIZED`, `AUTH_NOT_CONFIGURED`, `INVALID_MESSAGE`,
  `UNSUPPORTED_MESSAGE`, `FORBIDDEN`, `SUBSCRIPTION_LIMIT`,
  `TOO_MANY_CONNECTIONS`, `TOO_MANY_CONNECTIONS_FOR_ADDRESS`.

## Limits and recovery

- Global connections and per-address connections are capped (defaults 500 / 5).
  Over-limit connections receive an error frame and close with `1013`.
- Per-connection subscriptions are capped (default 50).
- Events are buffered per pact (default 200) for replay. `publish` is
  idempotent per `(pact, sequence)`: duplicates are neither retained nor sent.
- If a requested `since` cursor predates the retained buffer, the server emits
  `status: stale` with `reason: CURSOR_EXPIRED`, replays the oldest retained
  events, and reports the latest cursor.
- Missed heartbeats mark the connection `stale` (`HEARTBEAT_TIMEOUT`) and then
  terminate it. A reconnect with the same `jti` replaces the old socket and
  resumes from the supplied cursor.

## Compatibility

The previous unauthenticated broadcast firehose is removed. Unauthenticated
connections receive no events. Existing event consumers must request a scoped
token and send a `subscribe` frame. Event payload shape is unchanged
(`type`, `commitmentId`, `sequence`, plus existing event fields).

## Dependency assumptions

- PACT-070/073/076 own token issuance and party membership. This module assumes
  the issuer signs the scoped `pacts` claim after checking membership, and does
  not query the database itself.
- The indexer keeps publishing to Redis channel `pactum:events` with a
  ledger-global `sequence` and `commitmentId`. No protocol change is needed.
