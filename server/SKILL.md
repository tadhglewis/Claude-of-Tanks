---
name: server-skill
description: Headless world collision, and tests of the battle authority with it.
---

# claude-of-tanks / server

This copy of the game has no servers of its own: Devs Listened rooms connect the
players. See `docs/MULTIPLAYER-ARCHITECTURE.md`.

- `dedicatedWorldCollision.js` inflates match-local state from the generated
  collision manifest; do not hand-edit that manifest. After any change to
  `src/world`, run `npm run capture:collision`: a match server and the players
  must agree on every wall. Phones build one wreck less on some maps, so there
  they can still differ in a few places.
- The self-tests run whole battles on every map without a renderer.

## Verification

Run `npm test`.
