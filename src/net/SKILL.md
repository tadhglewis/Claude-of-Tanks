---
name: src-net-skill
description: Implement the transport-independent multiplayer protocol, lobby, authority, snapshots, and network adapters.
---

# claude-of-tanks / src/net

## Purpose

Provide one authoritative match path for solo play, rooms with friends and
public battles without importing Three.js rendering or DOM state.

## Mental model & key files

- `protocol.js` owns wire vocabulary and untrusted input validation.
- `lobby.js` owns teams, team size, readiness, permissions, and start policy.
- `matchRuntime.js` owns fixed ticks, input ordering, snapshots, and client time.
- `snapshot.js` owns quantization, visibility filtering, and interpolation.
- `snapshotWireCodec.js` owns compact binary snapshot rows; protocol v2 uses
  explicit snapshot acknowledgements, per-peer deltas, and periodic keyframes.
- `loopbackTransport.js` and `roomTransport.js` implement the same bounded
  transport contract. The second one uses a Devs Listened room.
- `matchServer.js` runs the lobby and the battle on a server of Devs Listened,
  where no player is the host. `npm run build:server` puts it in `dist/server.js`,
  also as part of `npm run build`. Only a page with `?server-file` uses it.
- `localSession.js` proves solo play traverses the real host/client path.
- `privateRoomSession.js` owns both sides of a room, and lets players enter
  during a battle; `privateMatchHandoff.js` deterministically fills open team
  slots with bots and releases the same transports to match authority.
- `browserBattleBridge.js` is presentation-only and must stay lazy from main.

## Patterns and invariants

- Player/entity identity is independent from `specId`.
- Authority accepts controls only; it computes every gameplay result.
- Spotting filters data before serialization.
- Queues, extrapolation, catch-up, sequences, and payload sizes are bounded.
- Control and events stay reliable and ordered. Only the newest snapshot and
  input count, and input goes out 30 times a second at most. Fire and
  consumable edges repeat until acknowledged, and authority deduplicates them.
- Modules remain Node-runnable with no DOM/WebGL dependency.
- Tests exercise the public host/client interface, not private internals.

## Verification

Run `node src/net/net.selftest.mjs`,
`node src/net/privateMatchHandoff.selftest.mjs`, then `npm test` and
`npm run build`. Network adapters additionally require browser-pair proof.
